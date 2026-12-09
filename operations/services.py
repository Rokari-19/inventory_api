from decimal import Decimal

from django.db import IntegrityError, transaction
from django.db.models import F
from django.utils import timezone
from rest_framework.exceptions import ValidationError, PermissionDenied

from .models import (
    AuditEvent, Location, Membership, OpeningStockImport, OpeningStockImportLine,
    Product, PurchaseOrder, PurchaseOrderLine, PurchaseReceipt, PurchaseReceiptLine,
    Sale, SaleLine, StockAdjustment, StockAdjustmentLine, StockBalance,
    StockMovement, StockTransfer, StockTransferLine,
)
from .permissions import membership_for, accessible_locations


MANAGER_ROLES = {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER}
STOCK_ROLES = MANAGER_ROLES | {Membership.Role.STOREKEEPER}
SALE_ROLES = STOCK_ROLES | {Membership.Role.SALES}


def _membership(user, organization, roles=None):
    membership = membership_for(user, organization)
    if not membership:
        raise PermissionDenied("Active organization membership is required.")
    if roles and membership.role not in roles:
        raise PermissionDenied("Your role cannot perform this operation.")
    return membership


def _location_access(user, organization, location, roles=None):
    membership = _membership(user, organization, roles)
    if location.organization_id != organization.id:
        raise ValidationError("Location does not belong to this organization.")
    allowed = accessible_locations(user, organization)
    if allowed is None or not allowed.filter(pk=location.pk).exists():
        raise PermissionDenied("You do not have access to this branch.")
    return membership


def _audit(organization, actor, action, instance, metadata=None):
    AuditEvent.objects.create(
        organization=organization, actor=actor, action=action,
        object_type=instance.__class__.__name__, object_id=str(instance.pk),
        metadata=metadata or {},
    )


def _validate_scope(product, location):
    if product.organization_id != location.organization_id:
        raise ValidationError("Product and location must belong to the same organization.")


def _same_movement(existing, product, location, quantity_delta, movement_type, reference, reason):
    return (
        existing.product_id == product.pk
        and existing.location_id == location.pk
        and existing.quantity_delta == quantity_delta
        and existing.movement_type == movement_type
        and existing.reference == reference
        and existing.reason == reason
    )


@transaction.atomic
def post_stock_movement(*, product, location, quantity_delta, movement_type,
                        user, idempotency_key, reference="", reason=""):
    """Lock one balance row, then append the immutable ledger entry."""
    _validate_scope(product, location)
    quantity_delta = Decimal(str(quantity_delta))
    if not quantity_delta.is_finite() or quantity_delta == 0:
        raise ValidationError("A stock movement cannot have a zero quantity.")
    if not idempotency_key:
        raise ValidationError("An idempotency key is required.")

    existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
    if existing:
        if not _same_movement(existing, product, location, quantity_delta, movement_type, reference, reason):
            raise ValidationError("Idempotency key was already used for a different operation.")
        return existing

    # get_or_create handles the first-writer race through the unique balance constraint.
    StockBalance.objects.get_or_create(product=product, location=location, defaults={"quantity": Decimal("0")})
    balance = StockBalance.objects.select_for_update().get(product=product, location=location)

    # Recheck after acquiring the balance lock. Concurrent retries for this balance
    # now observe the first transaction's committed ledger row.
    existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
    if existing:
        if not _same_movement(existing, product, location, quantity_delta, movement_type, reference, reason):
            raise ValidationError("Idempotency key was already used for a different operation.")
        return existing

    new_quantity = balance.quantity + quantity_delta
    if new_quantity < 0:
        raise ValidationError("Insufficient stock for this operation.")

    try:
        # Savepoint isolates a unique-key race when the same key is submitted against
        # a different balance row concurrently.
        with transaction.atomic():
            movement = StockMovement.objects.create(
                product=product, location=location, movement_type=movement_type,
                quantity_delta=quantity_delta, balance_after=new_quantity,
                reference=reference, reason=reason, idempotency_key=idempotency_key,
                created_by=user,
            )
    except IntegrityError:
        existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
        if existing and _same_movement(existing, product, location, quantity_delta, movement_type, reference, reason):
            return existing
        raise ValidationError("Idempotency key was concurrently used by another operation.")

    balance.quantity = new_quantity
    balance.save(update_fields=("quantity", "updated_at"))
    return movement


@transaction.atomic
def complete_sale(*, sale, user):
    sale = Sale.objects.select_for_update().get(pk=sale.pk)
    if sale.status != Sale.Status.DRAFT:
        raise ValidationError("Only draft sales can be completed.")
    if not sale.lines.exists():
        raise ValidationError("A sale must contain at least one line.")
    _location_access(user, sale.organization, sale.location, SALE_ROLES)
    for line in sale.lines.select_related("product").order_by("product_id"):
        post_stock_movement(
            product=line.product, location=sale.location, quantity_delta=-line.quantity,
            movement_type=StockMovement.Type.SALE, user=user,
            idempotency_key=f"sale:{sale.pk}:line:{line.pk}", reference=sale.reference,
        )
    sale.status = Sale.Status.COMPLETED
    sale.completed_at = timezone.now()
    sale.save(update_fields=("status", "completed_at", "updated_at"))
    _audit(sale.organization, user, "sale.completed", sale, {"reference": sale.reference})
    return sale


@transaction.atomic
def approve_purchase_order(*, purchase_order, user):
    order = PurchaseOrder.objects.select_for_update().get(pk=purchase_order.pk)
    _location_access(user, order.organization, order.destination, MANAGER_ROLES)
    if order.status != PurchaseOrder.Status.DRAFT:
        raise ValidationError("Only draft purchase orders can be approved.")
    if order.created_by_id == user.pk:
        raise ValidationError("A purchase order cannot be approved by its creator.")
    if not order.lines.exists():
        raise ValidationError("A purchase order must contain at least one line.")
    order.status = PurchaseOrder.Status.APPROVED
    order.approved_by = user
    order.save(update_fields=("status", "approved_by", "updated_at"))
    _audit(order.organization, user, "purchase_order.approved", order)
    return order


@transaction.atomic
def receive_purchase_order(*, purchase_order, received_lines, user, idempotency_key):
    order = PurchaseOrder.objects.select_for_update().get(pk=purchase_order.pk)
    _location_access(user, order.organization, order.destination, STOCK_ROLES)
    existing = PurchaseReceipt.objects.filter(purchase_order=order, idempotency_key=idempotency_key).first()
    if existing:
        submitted = {int(line_id): Decimal(str(quantity)) for line_id, quantity in received_lines.items()}
        stored = {line.purchase_order_line_id: line.quantity for line in existing.lines.all()}
        if submitted != stored:
            raise ValidationError("Receipt idempotency key was reused with a different payload.")
        return existing
    if order.status not in {PurchaseOrder.Status.APPROVED, PurchaseOrder.Status.PART_RECEIVED}:
        raise ValidationError("Only approved or partially received orders can be received.")
    if not received_lines:
        raise ValidationError("At least one received line is required.")

    lines = {line.pk: line for line in order.lines.select_for_update().select_related("product").order_by("product_id")}
    normalized = []
    for raw_line_id, raw_quantity in received_lines.items():
        try:
            line_id = int(raw_line_id)
            quantity = Decimal(str(raw_quantity))
        except (TypeError, ValueError, ArithmeticError):
            raise ValidationError("Receipt line identifiers and quantities must be valid.")
        line = lines.get(line_id)
        if line is None:
            raise ValidationError(f"Purchase-order line {line_id} does not belong to this order.")
        if quantity <= 0 or line.received_quantity + quantity > line.ordered_quantity:
            raise ValidationError("Received quantity must be positive and cannot exceed the outstanding quantity.")
        normalized.append((line, quantity))

    receipt = PurchaseReceipt.objects.create(
        purchase_order=order, idempotency_key=idempotency_key, received_by=user,
    )
    for line, quantity in sorted(normalized, key=lambda item: item[0].product_id):
        receipt_line = PurchaseReceiptLine.objects.create(
            receipt=receipt, purchase_order_line=line, quantity=quantity, unit_cost=line.unit_cost,
        )
        movement = post_stock_movement(
            product=line.product, location=order.destination, quantity_delta=quantity,
            movement_type=StockMovement.Type.RECEIPT, user=user,
            idempotency_key=f"po-receipt:{receipt.pk}:line:{receipt_line.pk}",
            reference=order.reference, reason=f"Receipt {receipt.pk}",
        )
        line.received_quantity += quantity
        line.save(update_fields=("received_quantity",))
    remaining = order.lines.filter(received_quantity__lt=F("ordered_quantity")).exists()
    order.status = PurchaseOrder.Status.PART_RECEIVED if remaining else PurchaseOrder.Status.RECEIVED
    order.save(update_fields=("status", "updated_at"))
    _audit(order.organization, user, "purchase_order.received", receipt, {
        "purchase_order_id": order.pk, "receipt_id": receipt.pk,
        "lines": [{"line_id": line.pk, "quantity": str(quantity)} for line, quantity in normalized],
    })
    return receipt


@transaction.atomic
def cancel_purchase_order(*, purchase_order, user):
    order = PurchaseOrder.objects.select_for_update().get(pk=purchase_order.pk)
    _location_access(user, order.organization, order.destination, MANAGER_ROLES)
    if order.status not in {PurchaseOrder.Status.DRAFT, PurchaseOrder.Status.APPROVED}:
        raise ValidationError("Only unreceived draft or approved orders can be cancelled.")
    if order.lines.filter(received_quantity__gt=0).exists():
        raise ValidationError("A purchase order with received quantities cannot be cancelled.")
    order.status = PurchaseOrder.Status.CANCELLED
    order.save(update_fields=("status", "updated_at"))
    _audit(order.organization, user, "purchase_order.cancelled", order)
    return order


@transaction.atomic
def approve_transfer(*, transfer, user):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    _location_access(user, transfer.organization, transfer.source, MANAGER_ROLES)
    _location_access(user, transfer.organization, transfer.destination, MANAGER_ROLES)
    if transfer.status != StockTransfer.Status.PENDING:
        raise ValidationError("Only pending transfers can be approved.")
    if transfer.requested_by_id == user.pk:
        raise ValidationError("The requester cannot approve their own transfer.")
    if not transfer.lines.exists():
        raise ValidationError("A transfer must contain at least one line.")
    transfer.status = StockTransfer.Status.APPROVED
    transfer.approved_by = user
    transfer.save(update_fields=("status", "approved_by", "updated_at"))
    _audit(transfer.organization, user, "transfer.approved", transfer)
    return transfer


@transaction.atomic
def reject_transfer(*, transfer, user, reason):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    _location_access(user, transfer.organization, transfer.source, MANAGER_ROLES)
    if transfer.status != StockTransfer.Status.PENDING:
        raise ValidationError("Only pending transfers can be rejected.")
    if not reason.strip():
        raise ValidationError("A rejection reason is required.")
    if transfer.requested_by_id == user.pk:
        raise ValidationError("The requester cannot review their own transfer.")
    transfer.status = StockTransfer.Status.REJECTED
    transfer.save(update_fields=("status", "updated_at"))
    _audit(transfer.organization, user, "transfer.rejected", transfer, {"reason": reason})
    return transfer


@transaction.atomic
def cancel_transfer(*, transfer, user):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    _location_access(user, transfer.organization, transfer.source, MANAGER_ROLES)
    if transfer.status not in {StockTransfer.Status.PENDING, StockTransfer.Status.APPROVED}:
        raise ValidationError("Only pending or approved transfers can be cancelled.")
    transfer.status = StockTransfer.Status.CANCELLED
    transfer.save(update_fields=("status", "updated_at"))
    _audit(transfer.organization, user, "transfer.cancelled", transfer)
    return transfer


@transaction.atomic
def dispatch_transfer(*, transfer, user):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    _location_access(user, transfer.organization, transfer.source, STOCK_ROLES)
    if transfer.status != StockTransfer.Status.APPROVED:
        raise ValidationError("Only approved transfers can be dispatched.")
    for line in transfer.lines.select_related("product").order_by("product_id"):
        post_stock_movement(
            product=line.product, location=transfer.source, quantity_delta=-line.quantity,
            movement_type=StockMovement.Type.TRANSFER_OUT, user=user,
            idempotency_key=f"transfer:{transfer.pk}:dispatch:{line.pk}",
            reference=transfer.reference, reason=f"Dispatch to location {transfer.destination_id}",
        )
    transfer.status = StockTransfer.Status.DISPATCHED
    transfer.dispatched_at = timezone.now()
    transfer.save(update_fields=("status", "dispatched_at", "updated_at"))
    _audit(transfer.organization, user, "transfer.dispatched", transfer)
    return transfer


@transaction.atomic
def receive_transfer(*, transfer, received_quantities, discrepancy_reasons, user):
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    _location_access(user, transfer.organization, transfer.destination, STOCK_ROLES)
    if transfer.status != StockTransfer.Status.DISPATCHED:
        raise ValidationError("Only dispatched transfers can be received.")
    lines = {line.pk: line for line in transfer.lines.select_for_update().select_related("product").order_by("product_id")}
    if set(map(int, received_quantities)) != set(lines):
        raise ValidationError("Provide a received quantity for every transfer line.")
    discrepancies = []
    for raw_line_id, raw_quantity in received_quantities.items():
        line = lines[int(raw_line_id)]
        quantity = Decimal(str(raw_quantity))
        if not quantity.is_finite() or quantity < 0 or quantity > line.quantity:
            raise ValidationError("Received quantity cannot be negative or exceed the dispatched quantity.")
        reason = (discrepancy_reasons or {}).get(str(line.pk), "").strip()
        if quantity != line.quantity and not reason:
            raise ValidationError(f"A discrepancy reason is required for transfer line {line.pk}.")
        if quantity:
            post_stock_movement(
                product=line.product, location=transfer.destination, quantity_delta=quantity,
                movement_type=StockMovement.Type.TRANSFER_IN, user=user,
                idempotency_key=f"transfer:{transfer.pk}:receive:{line.pk}",
                reference=transfer.reference, reason=f"Transfer receipt {transfer.reference}",
            )
        line.received_quantity = quantity
        line.discrepancy_reason = reason
        line.save(update_fields=("received_quantity", "discrepancy_reason"))
        if quantity != line.quantity:
            discrepancies.append({"line_id": line.pk, "dispatched": str(line.quantity),
                                  "received": str(quantity), "missing": str(line.quantity - quantity),
                                  "reason": reason})
    transfer.status = (StockTransfer.Status.RECEIVED_WITH_DISCREPANCY
                       if discrepancies else StockTransfer.Status.RECEIVED)
    transfer.received_at = timezone.now()
    transfer.save(update_fields=("status", "received_at", "updated_at"))
    _audit(transfer.organization, user, "transfer.received", transfer, {"discrepancies": discrepancies})
    return transfer


@transaction.atomic
def request_stock_adjustment(*, organization, location, reference, reason, lines, user):
    _location_access(user, organization, location, STOCK_ROLES)
    if not reason.strip():
        raise ValidationError("An adjustment reason is required.")
    if StockAdjustment.objects.filter(organization=organization, reference=reference).exists():
        raise ValidationError("Adjustment reference already exists.")
    adjustment = StockAdjustment.objects.create(
        organization=organization, location=location, reference=reference,
        reason=reason, requested_by=user,
    )
    seen = set()
    for item in lines:
        product = item["product"]
        delta = Decimal(str(item["quantity_delta"]))
        if product.organization_id != organization.id or product.pk in seen or delta == 0:
            raise ValidationError("Adjustment lines must contain unique organization products and non-zero deltas.")
        seen.add(product.pk)
        StockAdjustmentLine.objects.create(adjustment=adjustment, product=product, quantity_delta=delta)
    if not seen:
        raise ValidationError("At least one adjustment line is required.")
    _audit(organization, user, "stock_adjustment.requested", adjustment, {"reason": reason})
    return adjustment


@transaction.atomic
def review_stock_adjustment(*, adjustment, user, approve, review_note=""):
    adjustment = StockAdjustment.objects.select_for_update().get(pk=adjustment.pk)
    _location_access(user, adjustment.organization, adjustment.location, MANAGER_ROLES)
    if adjustment.status != StockAdjustment.Status.PENDING:
        raise ValidationError("Only pending adjustments can be reviewed.")
    if adjustment.requested_by_id == user.pk:
        raise ValidationError("The requester cannot approve their own adjustment.")
    if approve:
        for line in adjustment.lines.select_related("product").order_by("product_id"):
            post_stock_movement(
                product=line.product, location=adjustment.location,
                quantity_delta=line.quantity_delta,
                movement_type=(StockMovement.Type.ADJUSTMENT_IN if line.quantity_delta > 0
                               else StockMovement.Type.ADJUSTMENT_OUT),
                user=user, idempotency_key=f"adjustment:{adjustment.pk}:line:{line.pk}",
                reference=adjustment.reference, reason=adjustment.reason,
            )
        adjustment.status = StockAdjustment.Status.APPROVED
        action = "stock_adjustment.approved"
    else:
        if not review_note.strip():
            raise ValidationError("A rejection note is required.")
        adjustment.status = StockAdjustment.Status.REJECTED
        action = "stock_adjustment.rejected"
    adjustment.reviewed_by = user
    adjustment.reviewed_at = timezone.now()
    adjustment.review_note = review_note
    adjustment.save(update_fields=("status", "reviewed_by", "reviewed_at", "review_note", "updated_at"))
    _audit(adjustment.organization, user, action, adjustment, {"review_note": review_note})
    return adjustment


@transaction.atomic
def import_opening_stock(*, organization, location, reference, idempotency_key, rows, user):
    _location_access(user, organization, location, MANAGER_ROLES)
    if not rows:
        raise ValidationError("At least one opening-stock row is required.")
    normalized = []
    seen = set()
    for row in rows:
        product = row["product"]
        quantity = Decimal(str(row["quantity"]))
        if product.organization_id != organization.id or product.pk in seen or not quantity.is_finite() or quantity <= 0:
            raise ValidationError("Import rows require unique products in this organization and positive quantities.")
        seen.add(product.pk)
        normalized.append((product, quantity))

    existing = OpeningStockImport.objects.filter(organization=organization, idempotency_key=idempotency_key).first()
    if existing:
        stored = {line.product_id: line.quantity for line in existing.lines.all()}
        submitted = {product.pk: quantity for product, quantity in normalized}
        if existing.location_id != location.pk or existing.reference != reference or stored != submitted:
            raise ValidationError("Opening-stock idempotency key was reused with a different payload.")
        return existing

    # Lock every balance in a stable order before checking history. Recheck the
    # import key after the locks so a concurrent retry sees the committed batch.
    locked_balances = []
    for product, quantity in sorted(normalized, key=lambda item: item[0].pk):
        StockBalance.objects.get_or_create(product=product, location=location, defaults={"quantity": Decimal("0")})
        balance = StockBalance.objects.select_for_update().get(product=product, location=location)
        locked_balances.append((product, balance))

    existing = OpeningStockImport.objects.filter(organization=organization, idempotency_key=idempotency_key).first()
    if existing:
        stored = {line.product_id: line.quantity for line in existing.lines.all()}
        submitted = {product.pk: quantity for product, quantity in normalized}
        if existing.location_id != location.pk or existing.reference != reference or stored != submitted:
            raise ValidationError("Opening-stock idempotency key was reused with a different payload.")
        return existing

    for product, balance in locked_balances:
        if balance.quantity != 0 or StockMovement.objects.filter(product=product, location=location).exists():
            raise ValidationError(f"{product.sku} already has stock history; opening stock can only be imported once.")
    try:
        with transaction.atomic():
            stock_import = OpeningStockImport.objects.create(
                organization=organization, location=location, reference=reference,
                idempotency_key=idempotency_key, imported_by=user,
            )
    except IntegrityError:
        existing = OpeningStockImport.objects.filter(organization=organization, idempotency_key=idempotency_key).first()
        if existing:
            stored = {line.product_id: line.quantity for line in existing.lines.all()}
            submitted = {product.pk: quantity for product, quantity in normalized}
            if existing.location_id == location.pk and existing.reference == reference and stored == submitted:
                return existing
            raise ValidationError("Opening-stock idempotency key was concurrently reused with a different payload.")
        raise ValidationError("An opening-stock import with this reference already exists.")

    for product, quantity in normalized:
        movement = post_stock_movement(
            product=product, location=location, quantity_delta=quantity,
            movement_type=StockMovement.Type.OPENING, user=user,
            idempotency_key=f"opening-import:{stock_import.pk}:product:{product.pk}",
            reference=reference, reason="Initial branch stock import",
        )
        OpeningStockImportLine.objects.create(
            stock_import=stock_import, product=product, quantity=quantity, movement=movement,
        )
    _audit(organization, user, "opening_stock.imported", stock_import, {
        "location_id": location.pk, "product_count": len(normalized), "reference": reference,
    })
    return stock_import
