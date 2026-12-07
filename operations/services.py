import uuid
from decimal import Decimal

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .models import (
    AuditEvent, Location, Membership, Product, PurchaseOrder, PurchaseOrderLine,
    Sale, SaleLine, StockBalance, StockMovement, StockTransfer, StockTransferLine,
)
from .permissions import membership_for


def _validate_scope(product, location):
    if product.organization_id != location.organization_id:
        raise ValidationError("Product and location must belong to the same organization.")


@transaction.atomic
def post_stock_movement(*, product, location, quantity_delta, movement_type,
                        user, idempotency_key, reference="", reason=""):
    """Atomically update the materialized balance and append an immutable ledger row."""
    _validate_scope(product, location)
    if not quantity_delta:
        raise ValidationError("A stock movement cannot have a zero quantity.")
    existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
    if existing:
        if (existing.product_id, existing.location_id, existing.quantity_delta, existing.movement_type) != (
            product.pk, location.pk, quantity_delta, movement_type
        ):
            raise ValidationError("Idempotency key was already used for a different operation.")
        return existing

    balance, _ = StockBalance.objects.get_or_create(
        product=product, location=location, defaults={"quantity": Decimal("0")}
    )
    balance = StockBalance.objects.select_for_update().get(pk=balance.pk)
    new_quantity = balance.quantity + quantity_delta
    if new_quantity < 0:
        raise ValidationError("Insufficient stock for this operation.")

    balance.quantity = new_quantity
    balance.save(update_fields=("quantity", "updated_at"))
    return StockMovement.objects.create(
        product=product,
        location=location,
        movement_type=movement_type,
        quantity_delta=quantity_delta,
        balance_after=new_quantity,
        reference=reference,
        reason=reason,
        idempotency_key=idempotency_key,
        created_by=user,
    )


@transaction.atomic
def complete_sale(*, sale, user):
    sale = Sale.objects.select_for_update().get(pk=sale.pk)
    if sale.status != Sale.Status.DRAFT:
        raise ValidationError("Only draft sales can be completed.")
    if not sale.lines.exists():
        raise ValidationError("A sale must contain at least one line.")
    membership = membership_for(user, sale.organization)
    if not membership:
        raise ValidationError("You are not a member of this organization.")
    for line in sale.lines.select_related("product"):
        post_stock_movement(
            product=line.product,
            location=sale.location,
            quantity_delta=-line.quantity,
            movement_type=StockMovement.Type.SALE,
            user=user,
            idempotency_key=f"sale:{sale.pk}:line:{line.pk}",
            reference=sale.reference,
        )
    sale.status = Sale.Status.COMPLETED
    sale.completed_at = timezone.now()
    sale.save(update_fields=("status", "completed_at", "updated_at"))
    AuditEvent.objects.create(
        organization=sale.organization, actor=user, action="sale.completed",
        object_type="Sale", object_id=str(sale.pk), metadata={"reference": sale.reference},
    )
    return sale


@transaction.atomic
def receive_purchase_order(*, purchase_order, received_lines, user):
    order = PurchaseOrder.objects.select_for_update().get(pk=purchase_order.pk)
    if order.status not in {PurchaseOrder.Status.APPROVED, PurchaseOrder.Status.PART_RECEIVED}:
        raise ValidationError("Only approved or partially received orders can be received.")
    if not membership_for(user, order.organization):
        raise ValidationError("You are not a member of this organization.")
    lines = {line.pk: line for line in order.lines.select_for_update().select_related("product")}
    for line_id, quantity in received_lines.items():
        line = lines.get(int(line_id))
        if line is None:
            raise ValidationError(f"Line {line_id} does not belong to this purchase order.")
        quantity = Decimal(str(quantity))
        if quantity <= 0 or line.received_quantity + quantity > line.ordered_quantity:
            raise ValidationError("Received quantity must be positive and cannot exceed the outstanding quantity.")
        post_stock_movement(
            product=line.product, location=order.destination, quantity_delta=quantity,
            movement_type=StockMovement.Type.RECEIPT, user=user,
            idempotency_key=f"po:{order.pk}:line:{line.pk}:receipt:{line.received_quantity + quantity}",
            reference=order.reference,
        )
        line.received_quantity += quantity
        line.save(update_fields=("received_quantity",))
    remaining = order.lines.filter(received_quantity__lt=models_f("ordered_quantity")).exists()
    order.status = PurchaseOrder.Status.PART_RECEIVED if remaining else PurchaseOrder.Status.RECEIVED
    order.save(update_fields=("status", "updated_at"))
    return order


def models_f(field):
    from django.db.models import F
    return F(field)


@transaction.atomic
def dispatch_transfer(*, transfer, user):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    if transfer.status != StockTransfer.Status.APPROVED:
        raise ValidationError("Only approved transfers can be dispatched.")
    if not membership_for(user, transfer.organization):
        raise ValidationError("You are not a member of this organization.")
    for line in transfer.lines.select_related("product"):
        post_stock_movement(
            product=line.product, location=transfer.source, quantity_delta=-line.quantity,
            movement_type=StockMovement.Type.TRANSFER_OUT, user=user,
            idempotency_key=f"transfer:{transfer.pk}:out:{line.pk}", reference=transfer.reference,
        )
    transfer.status = StockTransfer.Status.DISPATCHED
    transfer.dispatched_at = timezone.now()
    transfer.save(update_fields=("status", "dispatched_at", "updated_at"))
    return transfer


@transaction.atomic
def receive_transfer(*, transfer, received_quantities, user):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    if transfer.status != StockTransfer.Status.DISPATCHED:
        raise ValidationError("Only dispatched transfers can be received.")
    lines = {line.pk: line for line in transfer.lines.select_for_update().select_related("product")}
    if set(map(int, received_quantities)) != set(lines):
        raise ValidationError("Provide a received quantity for every transfer line.")
    for line_id, raw_quantity in received_quantities.items():
        line = lines[int(line_id)]
        quantity = Decimal(str(raw_quantity))
        if quantity < 0 or quantity > line.quantity:
            raise ValidationError("Received quantity cannot be negative or exceed the dispatched quantity.")
        if quantity:
            post_stock_movement(
                product=line.product, location=transfer.destination, quantity_delta=quantity,
                movement_type=StockMovement.Type.TRANSFER_IN, user=user,
                idempotency_key=f"transfer:{transfer.pk}:in:{line.pk}", reference=transfer.reference,
            )
        line.received_quantity = quantity
        line.save(update_fields=("received_quantity",))
    transfer.status = StockTransfer.Status.RECEIVED
    transfer.received_at = timezone.now()
    transfer.save(update_fields=("status", "received_at", "updated_at"))
    return transfer
