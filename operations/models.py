from decimal import Decimal

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import Q


class TimeStampedModel(models.Model):
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class Organization(TimeStampedModel):
    name = models.CharField(max_length=180)
    slug = models.SlugField(max_length=200, unique=True)
    is_active = models.BooleanField(default=True)

    def __str__(self):
        return self.name


class Location(TimeStampedModel):
    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="locations")
    name = models.CharField(max_length=150)
    code = models.CharField(max_length=30)
    address = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ("name",)
        constraints = [
            models.UniqueConstraint(fields=("organization", "code"), name="uq_location_org_code"),
            models.UniqueConstraint(fields=("organization", "name"), name="uq_location_org_name"),
        ]

    def __str__(self):
        return f"{self.name} ({self.code})"


class Membership(TimeStampedModel):
    class Role(models.TextChoices):
        OWNER = "OWNER", "Owner"
        ADMIN = "ADMIN", "Administrator"
        MANAGER = "MANAGER", "Branch manager"
        STOREKEEPER = "STOREKEEPER", "Storekeeper"
        SALES = "SALES", "Sales attendant"
        AUDITOR = "AUDITOR", "Auditor"

    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="memberships")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="inventory_memberships")
    role = models.CharField(max_length=20, choices=Role.choices)
    locations = models.ManyToManyField(Location, blank=True, related_name="memberships")
    is_active = models.BooleanField(default=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("organization", "user"), name="uq_org_membership_user")
        ]


class Category(TimeStampedModel):
    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="categories")
    name = models.CharField(max_length=100)
    is_active = models.BooleanField(default=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("organization", "name"), name="uq_category_org_name")
        ]
        ordering = ("name",)

    def __str__(self):
        return self.name


class UnitOfMeasure(TimeStampedModel):
    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="units")
    name = models.CharField(max_length=60)
    symbol = models.CharField(max_length=12)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("organization", "symbol"), name="uq_unit_org_symbol")
        ]

    def __str__(self):
        return f"{self.name} ({self.symbol})"


class Product(TimeStampedModel):
    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="products")
    category = models.ForeignKey(Category, on_delete=models.PROTECT, related_name="products")
    unit = models.ForeignKey(UnitOfMeasure, on_delete=models.PROTECT, related_name="products")
    sku = models.CharField(max_length=64)
    name = models.CharField(max_length=180)
    description = models.TextField(blank=True)
    reorder_level = models.DecimalField(max_digits=16, decimal_places=3, default=0, validators=[MinValueValidator(0)])
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ("name",)
        constraints = [
            models.UniqueConstraint(fields=("organization", "sku"), name="uq_product_org_sku"),
            models.CheckConstraint(condition=Q(reorder_level__gte=0), name="ck_product_reorder_nonnegative"),
        ]
        indexes = [models.Index(fields=("organization", "name"))]

    def __str__(self):
        return f"{self.sku}: {self.name}"


class Supplier(TimeStampedModel):
    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="suppliers")
    name = models.CharField(max_length=180)
    email = models.EmailField(blank=True)
    phone = models.CharField(max_length=32, blank=True)
    address = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("organization", "name"), name="uq_supplier_org_name")
        ]

    def __str__(self):
        return self.name


class SupplierProduct(TimeStampedModel):
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="catalogue")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="supplier_links")
    supplier_sku = models.CharField(max_length=80, blank=True)
    last_unit_cost = models.DecimalField(max_digits=16, decimal_places=2, null=True, blank=True)
    minimum_order_quantity = models.DecimalField(max_digits=16, decimal_places=3, default=1, validators=[MinValueValidator(Decimal("0.001"))])

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("supplier", "product"), name="uq_supplier_product")
        ]


class StockBalance(TimeStampedModel):
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="stock_balances")
    location = models.ForeignKey(Location, on_delete=models.PROTECT, related_name="stock_balances")
    quantity = models.DecimalField(max_digits=16, decimal_places=3, default=0)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("product", "location"), name="uq_stock_product_location"),
            models.CheckConstraint(condition=Q(quantity__gte=0), name="ck_stock_quantity_nonnegative"),
        ]
        indexes = [models.Index(fields=("location", "product"))]


class StockMovement(models.Model):
    class Type(models.TextChoices):
        OPENING = "OPENING", "Opening balance"
        RECEIPT = "RECEIPT", "Purchase receipt"
        SALE = "SALE", "Sale"
        TRANSFER_OUT = "TRANSFER_OUT", "Transfer out"
        TRANSFER_IN = "TRANSFER_IN", "Transfer in"
        ADJUSTMENT_IN = "ADJUSTMENT_IN", "Positive adjustment"
        ADJUSTMENT_OUT = "ADJUSTMENT_OUT", "Negative adjustment"
        RETURN = "RETURN", "Customer return"
        REVERSAL = "REVERSAL", "Reversal"

    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="movements")
    location = models.ForeignKey(Location, on_delete=models.PROTECT, related_name="movements")
    movement_type = models.CharField(max_length=20, choices=Type.choices)
    quantity_delta = models.DecimalField(max_digits=16, decimal_places=3)
    balance_after = models.DecimalField(max_digits=16, decimal_places=3)
    reference = models.CharField(max_length=100, blank=True)
    idempotency_key = models.CharField(max_length=100, unique=True)
    reason = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="stock_movements")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at",)
        indexes = [
            models.Index(fields=("location", "product", "-created_at")),
            models.Index(fields=("movement_type", "-created_at")),
        ]


class PurchaseOrder(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "DRAFT", "Draft"
        APPROVED = "APPROVED", "Approved"
        PART_RECEIVED = "PART_RECEIVED", "Partially received"
        RECEIVED = "RECEIVED", "Received"
        CANCELLED = "CANCELLED", "Cancelled"

    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="purchase_orders")
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="purchase_orders")
    destination = models.ForeignKey(Location, on_delete=models.PROTECT, related_name="purchase_orders")
    reference = models.CharField(max_length=64)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="approved_purchase_orders")

    class Meta:
        constraints = [models.UniqueConstraint(fields=("organization", "reference"), name="uq_purchase_order_reference")]


class PurchaseOrderLine(models.Model):
    purchase_order = models.ForeignKey(PurchaseOrder, on_delete=models.PROTECT, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    ordered_quantity = models.DecimalField(max_digits=16, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    received_quantity = models.DecimalField(max_digits=16, decimal_places=3, default=0)
    unit_cost = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0"))])

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("purchase_order", "product"), name="uq_purchase_order_product"),
            models.CheckConstraint(condition=Q(received_quantity__gte=0), name="ck_po_received_nonnegative"),
            models.CheckConstraint(condition=Q(received_quantity__lte=models.F("ordered_quantity")), name="ck_po_received_lte_ordered"),
            models.CheckConstraint(condition=Q(ordered_quantity__gt=0), name="ck_po_ordered_positive"),
        ]


class StockTransfer(TimeStampedModel):
    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending approval"
        APPROVED = "APPROVED", "Approved"
        DISPATCHED = "DISPATCHED", "Dispatched"
        RECEIVED = "RECEIVED", "Received"
        RECEIVED_WITH_DISCREPANCY = "RECEIVED_WITH_DISCREPANCY", "Received with discrepancy"
        REJECTED = "REJECTED", "Rejected"
        CANCELLED = "CANCELLED", "Cancelled"

    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="transfers")
    reference = models.CharField(max_length=64)
    source = models.ForeignKey(Location, on_delete=models.PROTECT, related_name="outgoing_transfers")
    destination = models.ForeignKey(Location, on_delete=models.PROTECT, related_name="incoming_transfers")
    status = models.CharField(max_length=30, choices=Status.choices, default=Status.PENDING)
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="requested_transfers")
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="approved_transfers")
    dispatched_at = models.DateTimeField(null=True, blank=True)
    received_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("organization", "reference"), name="uq_transfer_reference"),
            models.CheckConstraint(condition=~Q(source=models.F("destination")), name="ck_transfer_distinct_locations"),
        ]


class StockTransferLine(models.Model):
    transfer = models.ForeignKey(StockTransfer, on_delete=models.PROTECT, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=16, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    received_quantity = models.DecimalField(max_digits=16, decimal_places=3, null=True, blank=True)
    discrepancy_reason = models.TextField(blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("transfer", "product"), name="uq_transfer_product"),
            models.CheckConstraint(condition=Q(quantity__gt=0), name="ck_transfer_quantity_positive"),
            models.CheckConstraint(
                condition=Q(received_quantity__isnull=True) | (
                    Q(received_quantity__gte=0) & Q(received_quantity__lte=models.F("quantity"))
                ),
                name="ck_transfer_received_within_dispatched",
            ),
            models.CheckConstraint(
                condition=Q(received_quantity__isnull=True) | Q(received_quantity=models.F("quantity")) | ~Q(discrepancy_reason=""),
                name="ck_transfer_discrepancy_has_reason",
            ),
        ]


class Sale(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "DRAFT", "Draft"
        COMPLETED = "COMPLETED", "Completed"
        VOIDED = "VOIDED", "Voided"

    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="sales")
    location = models.ForeignKey(Location, on_delete=models.PROTECT, related_name="sales")
    reference = models.CharField(max_length=64)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.DRAFT)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("organization", "reference"), name="uq_sale_reference")]


class SaleLine(models.Model):
    sale = models.ForeignKey(Sale, on_delete=models.PROTECT, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=16, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_price = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0"))])

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("sale", "product"), name="uq_sale_product"),
            models.CheckConstraint(condition=Q(quantity__gt=0), name="ck_sale_quantity_positive"),
        ]


class AuditEvent(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="audit_events")
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    action = models.CharField(max_length=80)
    object_type = models.CharField(max_length=100)
    object_id = models.CharField(max_length=64)
    metadata = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at",)
        indexes = [models.Index(fields=("organization", "-created_at"))]



class PurchaseReceipt(models.Model):
    purchase_order = models.ForeignKey(PurchaseOrder, on_delete=models.PROTECT, related_name="receipts")
    idempotency_key = models.CharField(max_length=100)
    received_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    received_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("purchase_order", "idempotency_key"), name="uq_po_receipt_idempotency"),
        ]
        ordering = ("-received_at",)


class PurchaseReceiptLine(models.Model):
    receipt = models.ForeignKey(PurchaseReceipt, on_delete=models.PROTECT, related_name="lines")
    purchase_order_line = models.ForeignKey(PurchaseOrderLine, on_delete=models.PROTECT, related_name="receipt_lines")
    quantity = models.DecimalField(max_digits=16, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_cost = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0"))])


class StockAdjustment(TimeStampedModel):
    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending approval"
        APPROVED = "APPROVED", "Approved"
        REJECTED = "REJECTED", "Rejected"

    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="stock_adjustments")
    location = models.ForeignKey(Location, on_delete=models.PROTECT, related_name="stock_adjustments")
    reference = models.CharField(max_length=64)
    reason = models.TextField()
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.PENDING)
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="requested_stock_adjustments")
    reviewed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="reviewed_stock_adjustments")
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_note = models.TextField(blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("organization", "reference"), name="uq_adjustment_org_reference"),
        ]
        ordering = ("-created_at",)


class StockAdjustmentLine(models.Model):
    adjustment = models.ForeignKey(StockAdjustment, on_delete=models.PROTECT, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    quantity_delta = models.DecimalField(max_digits=16, decimal_places=3)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("adjustment", "product"), name="uq_adjustment_product"),
            models.CheckConstraint(condition=~Q(quantity_delta=0), name="ck_adjustment_delta_nonzero"),
        ]


class OpeningStockImport(TimeStampedModel):
    organization = models.ForeignKey(Organization, on_delete=models.PROTECT, related_name="opening_stock_imports")
    location = models.ForeignKey(Location, on_delete=models.PROTECT, related_name="opening_stock_imports")
    reference = models.CharField(max_length=64)
    idempotency_key = models.CharField(max_length=100)
    imported_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("organization", "idempotency_key"), name="uq_opening_import_idempotency"),
            models.UniqueConstraint(fields=("organization", "reference"), name="uq_opening_import_reference"),
        ]
        ordering = ("-created_at",)


class OpeningStockImportLine(models.Model):
    stock_import = models.ForeignKey(OpeningStockImport, on_delete=models.PROTECT, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=16, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    movement = models.OneToOneField(StockMovement, on_delete=models.PROTECT, related_name="opening_import_line")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("stock_import", "product"), name="uq_opening_import_product"),
        ]
