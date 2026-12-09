from decimal import Decimal
from django.db import IntegrityError, transaction
from django.db.models import F
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .models import (
    AuditEvent, PurchaseOrder, PurchaseOrderLine, PurchaseReceipt, PurchaseReceiptLine,
    Sale, SaleLine, StockAdjustment, StockAdjustmentLine, StockBalance, StockMovement,
    StockTransfer,
)
from .permissions import ensure_location_access, membership_for, require_role


def write_audit(*, organization, actor, action, instance, metadata=None):
    return AuditEvent.objects.create(
        organization=organization,
        actor=actor,
        action=action,
        object_type=instance.__class__.__name__,
        object_id=str(instance.pk),
        metadata=metadata or {},
    )


def _validate_scope(product, location):
    if product.organization_id != location.organization_id:
        raise ValidationError("Product and location must belong to the same organization.")


def _same_movement(existing, *, product, location, quantity_delta, movement_type):
    return (
        existing.product_id == product.pk
        and existing.location_id == location.pk
        and existing.quantity_delta == quantity_delta
        and existing.movement_type == movement_type
    )


@transaction.atomic
def post_stock_movement(*, product, location, quantity_delta, movement_type, user,
                        idempotency_key, reference="", reason=""):
    """Lock the materialized balance and append one immutable ledger event."""
    _validate_scope(product, location)
    quantity_delta = Decimal(str(quantity_delta))
    if quantity_delta == 0:
        raise ValidationError("A stock movement cannot have a zero quantity.")
    if not idempotency_key or len(idempotency_key) > 150:
        raise ValidationError("A valid idempotency key (max 150 characters) is required.")

    existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
    if existing:
        if not _same_movement(existing, product=product, location=location,
                              quantity_delta=quantity_delta, movement_type=movement_type):
            raise ValidationError("Idempotency key was already used for a different operation.")
        return existing

    balance, _ = StockBalance.objects.get_or_create(
        product=product, location=location, defaults={"quantity": Decimal("0")}
    )
    balance = StockBalance.objects.select_for_update().get(pk=balance.pk)

    # A second check after the row lock handles concurrent retries for the same stock item.
    existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
    if existing:
        if not _same_movement(existing, product=product, location=location,
                              quantity_delta=quantity_delta, movement_type=movement_type):
            raise ValidationError("Idempotency key was already used for a different operation.")
        return existing

    new_quantity = balance.quantity + quantity_delta
    if new_quantity < 0:
        raise ValidationError("Insufficient stock for this operation.")

    # The savepoint makes a duplicate key on another product/location safe: the balance
    # update rolls back with the failed insert before we return the winning movement.
    try:
        with transaction.atomic():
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
    except IntegrityError:
        existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
        if existing and _same_movement(existing, product=product, location=location,
                                       quantity_delta=quantity_delta, movement_type=movement_type):
            return existing
        raise ValidationError("The idempotency key conflicts with another stock operation.")


@transaction.atomic
def post_opening_balance(*, product, location, quantity, user, idempotency_key):
    quantity = Decimal(str(quantity))
    if quantity <= 0:
        raise ValidationError("Opening quantity must be greater than zero.")
    _validate_scope(product, location)
    existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
    if existing:
        if _same_movement(existing, product=product, location=location,
                          quantity_delta=quantity, movement_type=StockMovement.Type.OPENING):
            return existing
        raise ValidationError("Idempotency key was already used for another operation.")
    balance, _ = StockBalance.objects.get_or_create(
        product=product, location=location, defaults={"quantity": Decimal("0")}
    )
    balance = StockBalance.objects.select_for_update().get(pk=balance.pk)
    existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
    if existing:
        if _same_movement(
            existing, product=product, location=location,
            quantity_delta=quantity, movement_type=StockMovement.Type.OPENING,
        ):
            return existing
        raise ValidationError("Idempotency key was already used for another operation.")
    if balance.quantity != 0 or StockMovement.objects.filter(product=product, location=location).exists():
        raise ValidationError("Opening balance can only be posted before any stock movement.")
    movement = post_stock_movement(
        product=product, location=location, quantity_delta=quantity,
        movement_type=StockMovement.Type.OPENING, user=user,
        idempotency_key=idempotency_key, reference="OPENING",
        reason="Initial stock count",
    )
    write_audit(
        organization=product.organization, actor=user,
        action="stock.opening_balance.posted", instance=movement,
        metadata={"location_id": location.pk, "product_id": product.pk, "quantity": str(quantity)},
    )
    return movement


@transaction.atomic
def complete_sale(*, sale, user):
    sale = Sale.objects.select_for_update().get(pk=sale.pk)
    if sale.status != Sale.Status.DRAFT:
        raise ValidationError("Only draft sales can be completed.")
    lines = list(sale.lines.select_related("product"))
    if not lines:
        raise ValidationError("A sale must contain at least one line.")
    membership = require_role(user, sale.organization, "sell")
    ensure_location_access(user, sale.organization, sale.location)
    for line in lines:
        post_stock_movement(
            product=line.product, location=sale.location, quantity_delta=-line.quantity,
            movement_type=StockMovement.Type.SALE, user=user,
            idempotency_key=f"sale:{sale.pk}:line:{line.pk}", reference=sale.reference,
        )
    sale.status = Sale.Status.COMPLETED
    sale.completed_at = timezone.now()
    sale.save(update_fields=("status", "completed_at", "updated_at"))
    write_audit(organization=sale.organization, actor=user, action="sale.completed",
                instance=sale, metadata={"reference": sale.reference, "line_count": len(lines), "location_id": sale.location_id})
    return sale


@transaction.atomic
def void_sale(*, sale, user, reason):
    sale = Sale.objects.select_for_update().get(pk=sale.pk)
    if sale.status != Sale.Status.COMPLETED:
        raise ValidationError("Only completed sales can be voided.")
    require_role(user, sale.organization, "void_sales")
    for line in sale.lines.select_related("product"):
        post_stock_movement(
            product=line.product, location=sale.location, quantity_delta=line.quantity,
            movement_type=StockMovement.Type.REVERSAL, user=user,
            idempotency_key=f"sale:{sale.pk}:void:{line.pk}",
            reference=sale.reference, reason=reason,
        )
    sale.status = Sale.Status.VOIDED
    sale.save(update_fields=("status", "updated_at"))
    write_audit(organization=sale.organization, actor=user, action="sale.voided",
                instance=sale, metadata={"reference": sale.reference, "reason": reason, "location_id": sale.location_id})
    return sale


@transaction.atomic
def receive_purchase_order(*, purchase_order, received_lines, user, idempotency_key):
    order = PurchaseOrder.objects.select_for_update().get(pk=purchase_order.pk)
    require_role(user, order.organization, "dispatch_stock")
    ensure_location_access(user, order.organization, order.destination)
    normalized = {int(line_id): Decimal(str(quantity)) for line_id, quantity in received_lines.items()}
    if not normalized or any(quantity <= 0 for quantity in normalized.values()):
        raise ValidationError("Provide one or more positive received quantities.")
    prior = PurchaseReceipt.objects.filter(idempotency_key=idempotency_key).first()
    if prior:
        prior_payload = {line.purchase_order_line_id: line.received_quantity for line in prior.lines.all()}
        if prior.purchase_order_id != order.pk or prior_payload != normalized:
            raise ValidationError("Idempotency key was already used for a different receipt.")
        return prior
    if order.status not in {PurchaseOrder.Status.APPROVED, PurchaseOrder.Status.PART_RECEIVED}:
        raise ValidationError("Only approved or partially received purchase orders can be received.")

    lines = {line.pk: line for line in order.lines.select_for_update().select_related("product")}
    if set(normalized) - set(lines):
        raise ValidationError("A receipt line does not belong to this purchase order.")
    for line_id, quantity in normalized.items():
        line = lines[line_id]
        if line.received_quantity + quantity > line.ordered_quantity:
            raise ValidationError(f"Receipt exceeds the outstanding quantity for product {line.product.sku}.")

    receipt = PurchaseReceipt.objects.create(
        purchase_order=order, idempotency_key=idempotency_key, created_by=user
    )
    for line_id, quantity in normalized.items():
        line = lines[line_id]
        receipt_line = PurchaseReceiptLine.objects.create(
            receipt=receipt, purchase_order_line=line, received_quantity=quantity
        )
        post_stock_movement(
            product=line.product, location=order.destination, quantity_delta=quantity,
            movement_type=StockMovement.Type.RECEIPT, user=user,
            idempotency_key=f"purchase-receipt:{receipt.pk}:line:{receipt_line.pk}",
            reference=order.reference,
        )
        line.received_quantity += quantity
        line.save(update_fields=("received_quantity",))
    remaining = order.lines.filter(received_quantity__lt=F("ordered_quantity")).exists()
    order.status = PurchaseOrder.Status.PART_RECEIVED if remaining else PurchaseOrder.Status.RECEIVED
    order.save(update_fields=("status", "updated_at"))
    write_audit(organization=order.organization, actor=user, action="purchase_order.received",
                instance=order, metadata={"receipt_id": receipt.pk, "idempotency_key": idempotency_key, "location_id": order.destination_id})
    return receipt


@transaction.atomic
def approve_purchase_order(*, purchase_order, user):
    order = PurchaseOrder.objects.select_for_update().get(pk=purchase_order.pk)
    require_role(user, order.organization, "manage_purchasing")
    if order.status != PurchaseOrder.Status.DRAFT:
        raise ValidationError("Only draft purchase orders can be approved.")
    if not order.lines.exists():
        raise ValidationError("A purchase order must contain at least one line.")
    order.status = PurchaseOrder.Status.APPROVED
    order.approved_by = user
    order.save(update_fields=("status", "approved_by", "updated_at"))
    write_audit(organization=order.organization, actor=user, action="purchase_order.approved", instance=order, metadata={"location_id": order.destination_id})
    return order


@transaction.atomic
def dispatch_transfer(*, transfer, user):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    if transfer.status != StockTransfer.Status.APPROVED:
        raise ValidationError("Only approved transfers can be dispatched.")
    require_role(user, transfer.organization, "dispatch_stock")
    ensure_location_access(user, transfer.organization, transfer.source)
    lines = list(transfer.lines.select_related("product"))
    if not lines:
        raise ValidationError("A transfer must contain at least one line.")
    for line in lines:
        post_stock_movement(
            product=line.product, location=transfer.source, quantity_delta=-line.quantity,
            movement_type=StockMovement.Type.TRANSFER_OUT, user=user,
            idempotency_key=f"transfer:{transfer.pk}:out:{line.pk}", reference=transfer.reference,
        )
    transfer.status = StockTransfer.Status.DISPATCHED
    transfer.dispatched_at = timezone.now()
    transfer.save(update_fields=("status", "dispatched_at", "updated_at"))
    write_audit(organization=transfer.organization, actor=user, action="transfer.dispatched", instance=transfer, metadata={"source_location_id": transfer.source_id, "destination_location_id": transfer.destination_id})
    return transfer


@transaction.atomic
def approve_transfer(*, transfer, user):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    require_role(user, transfer.organization, "manage_transfers")
    if transfer.status != StockTransfer.Status.PENDING:
        raise ValidationError("Only pending transfers can be approved.")
    ensure_location_access(user, transfer.organization, transfer.source)
    if not transfer.lines.exists():
        raise ValidationError("A transfer must contain at least one line.")
    ensure_location_access(user, transfer.organization, transfer.source)
    transfer.status = StockTransfer.Status.APPROVED
    transfer.approved_by = user
    transfer.save(update_fields=("status", "approved_by", "updated_at"))
    write_audit(organization=transfer.organization, actor=user, action="transfer.approved", instance=transfer, metadata={"source_location_id": transfer.source_id, "destination_location_id": transfer.destination_id})
    return transfer


@transaction.atomic
def receive_transfer(*, transfer, received_quantities, discrepancy_reasons, user):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    if transfer.status != StockTransfer.Status.DISPATCHED:
        raise ValidationError("Only dispatched transfers can be received.")
    require_role(user, transfer.organization, "dispatch_stock")
    ensure_location_access(user, transfer.organization, transfer.destination)
    lines = {line.pk: line for line in transfer.lines.select_for_update().select_related("product")}
    quantities = {int(k): Decimal(str(v)) for k, v in received_quantities.items()}
    if set(quantities) != set(lines):
        raise ValidationError("Provide a received quantity for every transfer line.")
    discrepancy_reasons = {int(k): str(v).strip() for k, v in discrepancy_reasons.items()}
    for line_id, quantity in quantities.items():
        line = lines[line_id]
        if quantity < 0 or quantity > line.quantity:
            raise ValidationError("Received quantity cannot be negative or exceed the dispatched quantity.")
        if quantity < line.quantity and not discrepancy_reasons.get(line_id):
            raise ValidationError(f"A discrepancy reason is required for {line.product.sku}.")
        if quantity:
            post_stock_movement(
                product=line.product, location=transfer.destination, quantity_delta=quantity,
                movement_type=StockMovement.Type.TRANSFER_IN, user=user,
                idempotency_key=f"transfer:{transfer.pk}:in:{line.pk}", reference=transfer.reference,
            )
        line.received_quantity = quantity
        line.discrepancy_reason = discrepancy_reasons.get(line_id, "")
        line.save(update_fields=("received_quantity", "discrepancy_reason"))
    transfer.status = StockTransfer.Status.RECEIVED
    transfer.received_at = timezone.now()
    transfer.save(update_fields=("status", "received_at", "updated_at"))
    write_audit(organization=transfer.organization, actor=user, action="transfer.received",
                instance=transfer, metadata={"lines": len(lines), "has_discrepancy": any(quantities[k] < lines[k].quantity for k in lines), "source_location_id": transfer.source_id, "destination_location_id": transfer.destination_id})
    return transfer


@transaction.atomic
def reject_transfer(*, transfer, user, reason):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    require_role(user, transfer.organization, "manage_transfers")
    if transfer.status != StockTransfer.Status.PENDING:
        raise ValidationError("Only pending transfers can be rejected.")
    ensure_location_access(user, transfer.organization, transfer.source)
    transfer.status = StockTransfer.Status.REJECTED
    transfer.save(update_fields=("status", "updated_at"))
    write_audit(organization=transfer.organization, actor=user, action="transfer.rejected",
                instance=transfer, metadata={"reason": reason, "source_location_id": transfer.source_id, "destination_location_id": transfer.destination_id})
    return transfer


@transaction.atomic
def approve_adjustment(*, adjustment, user):
    adjustment = StockAdjustment.objects.select_for_update().get(pk=adjustment.pk)
    require_role(user, adjustment.organization, "manage_adjustments")
    if adjustment.status != StockAdjustment.Status.PENDING:
        raise ValidationError("Only pending adjustments can be approved.")
    ensure_location_access(user, adjustment.organization, adjustment.location)
    lines = list(adjustment.lines.select_related("product"))
    if not lines:
        raise ValidationError("An adjustment must contain at least one line.")
    for line in lines:
        movement_type = (
            StockMovement.Type.ADJUSTMENT_IN if line.quantity_delta > 0
            else StockMovement.Type.ADJUSTMENT_OUT
        )
        post_stock_movement(
            product=line.product, location=adjustment.location,
            quantity_delta=line.quantity_delta, movement_type=movement_type,
            user=user, idempotency_key=f"adjustment:{adjustment.pk}:line:{line.pk}",
            reference=adjustment.reference, reason=adjustment.reason,
        )
    adjustment.status = StockAdjustment.Status.APPROVED
    adjustment.reviewed_by = user
    adjustment.save(update_fields=("status", "reviewed_by", "updated_at"))
    write_audit(organization=adjustment.organization, actor=user, action="stock_adjustment.approved",
                instance=adjustment, metadata={"reason": adjustment.reason, "location_id": adjustment.location_id})
    return adjustment


@transaction.atomic
def reject_adjustment(*, adjustment, user, reason):
    adjustment = StockAdjustment.objects.select_for_update().get(pk=adjustment.pk)
    require_role(user, adjustment.organization, "manage_adjustments")
    if adjustment.status != StockAdjustment.Status.PENDING:
        raise ValidationError("Only pending adjustments can be rejected.")
    adjustment.status = StockAdjustment.Status.REJECTED
    adjustment.reviewed_by = user
    adjustment.save(update_fields=("status", "reviewed_by", "updated_at"))
    write_audit(organization=adjustment.organization, actor=user, action="stock_adjustment.rejected",
                instance=adjustment, metadata={"reason": reason, "location_id": adjustment.location_id})
    return adjustment


@transaction.atomic
def cancel_transfer(*, transfer, user, reason):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    require_role(user, transfer.organization, "manage_transfers")
    if transfer.status not in {StockTransfer.Status.PENDING, StockTransfer.Status.APPROVED}:
        raise ValidationError("Only pending or approved transfers can be cancelled.")
    ensure_location_access(user, transfer.organization, transfer.source)
    transfer.status = StockTransfer.Status.CANCELLED
    transfer.save(update_fields=("status", "updated_at"))
    write_audit(
        organization=transfer.organization, actor=user, action="transfer.cancelled",
        instance=transfer,
        metadata={
            "reason": reason,
            "source_location_id": transfer.source_id,
            "destination_location_id": transfer.destination_id,
        },
    )
    return transfer


@transaction.atomic
def cancel_purchase_order(*, purchase_order, user):
    order = PurchaseOrder.objects.select_for_update().get(pk=purchase_order.pk)
    require_role(user, order.organization, "manage_purchasing")
    ensure_location_access(user, order.organization, order.destination)
    if order.status not in {PurchaseOrder.Status.DRAFT, PurchaseOrder.Status.APPROVED}:
        raise ValidationError("Only draft or approved purchase orders can be cancelled.")
    if order.lines.filter(received_quantity__gt=0).exists():
        raise ValidationError("A purchase order with received quantities cannot be cancelled.")
    order.status = PurchaseOrder.Status.CANCELLED
    order.save(update_fields=("status", "updated_at"))
    write_audit(
        organization=order.organization, actor=user, action="purchase_order.cancelled",
        instance=order, metadata={"location_id": order.destination_id},
    )
    return order
