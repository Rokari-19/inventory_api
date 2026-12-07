import django.core.validators
import django.db.models.deletion
import django.db.models.functions.datetime
from decimal import Decimal
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="Organization",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("name", models.CharField(max_length=180)),
                ("slug", models.SlugField(max_length=200, unique=True)),
                ("is_active", models.BooleanField(default=True)),
            ],
        ),
        migrations.CreateModel(
            name="Location",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("name", models.CharField(max_length=150)),
                ("code", models.CharField(max_length=30)),
                ("address", models.TextField(blank=True)),
                ("is_active", models.BooleanField(default=True)),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="locations", to="operations.organization")),
            ],
            options={
                "ordering": ("name",),
                "constraints": [
                    models.UniqueConstraint(fields=("organization", "code"), name="uq_location_org_code"),
                    models.UniqueConstraint(fields=("organization", "name"), name="uq_location_org_name"),
                ],
            },
        ),
        migrations.CreateModel(
            name="Category",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("name", models.CharField(max_length=100)),
                ("is_active", models.BooleanField(default=True)),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="categories", to="operations.organization")),
            ],
            options={
                "ordering": ("name",),
                "constraints": [models.UniqueConstraint(fields=("organization", "name"), name="uq_category_org_name")],
            },
        ),
        migrations.CreateModel(
            name="UnitOfMeasure",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("name", models.CharField(max_length=60)),
                ("symbol", models.CharField(max_length=12)),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="units", to="operations.organization")),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("organization", "symbol"), name="uq_unit_org_symbol")]},
        ),
        migrations.CreateModel(
            name="Product",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("sku", models.CharField(max_length=64)),
                ("name", models.CharField(max_length=180)),
                ("description", models.TextField(blank=True)),
                ("reorder_level", models.DecimalField(decimal_places=3, default=0, max_digits=16, validators=[django.core.validators.MinValueValidator(0)])),
                ("is_active", models.BooleanField(default=True)),
                ("category", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="products", to="operations.category")),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="products", to="operations.organization")),
                ("unit", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="products", to="operations.unitofmeasure")),
            ],
            options={
                "ordering": ("name",),
                "constraints": [
                    models.UniqueConstraint(fields=("organization", "sku"), name="uq_product_org_sku"),
                    models.CheckConstraint(condition=models.Q(("reorder_level__gte", 0)), name="ck_product_reorder_nonnegative"),
                ],
                "indexes": [models.Index(fields=["organization", "name"], name="op_product_org_name_idx")],
            },
        ),
        migrations.CreateModel(
            name="Supplier",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("name", models.CharField(max_length=180)),
                ("email", models.EmailField(blank=True, max_length=254)),
                ("phone", models.CharField(blank=True, max_length=32)),
                ("address", models.TextField(blank=True)),
                ("is_active", models.BooleanField(default=True)),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="suppliers", to="operations.organization")),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("organization", "name"), name="uq_supplier_org_name")]},
        ),
        migrations.CreateModel(
            name="Membership",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("role", models.CharField(choices=[("OWNER", "Owner"), ("ADMIN", "Administrator"), ("MANAGER", "Branch manager"), ("STOREKEEPER", "Storekeeper"), ("SALES", "Sales attendant"), ("AUDITOR", "Auditor")], max_length=20)),
                ("is_active", models.BooleanField(default=True)),
                ("locations", models.ManyToManyField(blank=True, related_name="memberships", to="operations.location")),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="memberships", to="operations.organization")),
                ("user", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="inventory_memberships", to=settings.AUTH_USER_MODEL)),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("organization", "user"), name="uq_org_membership_user")]},
        ),
        migrations.CreateModel(
            name="SupplierProduct",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("supplier_sku", models.CharField(blank=True, max_length=80)),
                ("last_unit_cost", models.DecimalField(blank=True, decimal_places=2, max_digits=16, null=True)),
                ("minimum_order_quantity", models.DecimalField(decimal_places=3, default=1, max_digits=16, validators=[django.core.validators.MinValueValidator(Decimal("0.001"))])),
                ("product", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="supplier_links", to="operations.product")),
                ("supplier", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="catalogue", to="operations.supplier")),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("supplier", "product"), name="uq_supplier_product")]},
        ),
        migrations.CreateModel(
            name="StockBalance",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("quantity", models.DecimalField(decimal_places=3, default=0, max_digits=16)),
                ("location", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="stock_balances", to="operations.location")),
                ("product", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="stock_balances", to="operations.product")),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(fields=("product", "location"), name="uq_stock_product_location"),
                    models.CheckConstraint(condition=models.Q(("quantity__gte", 0)), name="ck_stock_quantity_nonnegative"),
                ],
                "indexes": [models.Index(fields=["location", "product"], name="op_stock_loc_prod_idx")],
            },
        ),
        migrations.CreateModel(
            name="StockMovement",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("movement_type", models.CharField(choices=[("OPENING", "Opening balance"), ("RECEIPT", "Purchase receipt"), ("SALE", "Sale"), ("TRANSFER_OUT", "Transfer out"), ("TRANSFER_IN", "Transfer in"), ("ADJUSTMENT_IN", "Positive adjustment"), ("ADJUSTMENT_OUT", "Negative adjustment"), ("RETURN", "Customer return"), ("REVERSAL", "Reversal")], max_length=20)),
                ("quantity_delta", models.DecimalField(decimal_places=3, max_digits=16)),
                ("balance_after", models.DecimalField(decimal_places=3, max_digits=16)),
                ("reference", models.CharField(blank=True, max_length=100)),
                ("idempotency_key", models.CharField(max_length=150, unique=True)),
                ("reason", models.TextField(blank=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("created_by", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="stock_movements", to=settings.AUTH_USER_MODEL)),
                ("location", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="movements", to="operations.location")),
                ("product", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="movements", to="operations.product")),
            ],
            options={
                "ordering": ("-created_at",),
                "constraints": [models.CheckConstraint(condition=~models.Q(("quantity_delta", 0)), name="ck_movement_nonzero")],
                "indexes": [
                    models.Index(fields=["location", "product", "-created_at"], name="op_move_loc_prod_date_idx"),
                    models.Index(fields=["movement_type", "-created_at"], name="op_move_type_date_idx"),
                ],
            },
        ),
        migrations.CreateModel(
            name="PurchaseOrder",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("reference", models.CharField(max_length=64)),
                ("status", models.CharField(choices=[("DRAFT", "Draft"), ("APPROVED", "Approved"), ("PART_RECEIVED", "Partially received"), ("RECEIVED", "Received"), ("CANCELLED", "Cancelled")], default="DRAFT", max_length=20)),
                ("approved_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="approved_purchase_orders", to=settings.AUTH_USER_MODEL)),
                ("created_by", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
                ("destination", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="purchase_orders", to="operations.location")),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="purchase_orders", to="operations.organization")),
                ("supplier", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="purchase_orders", to="operations.supplier")),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("organization", "reference"), name="uq_purchase_order_reference")]},
        ),
        migrations.CreateModel(
            name="PurchaseOrderLine",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("ordered_quantity", models.DecimalField(decimal_places=3, max_digits=16, validators=[django.core.validators.MinValueValidator(Decimal("0.001"))])),
                ("received_quantity", models.DecimalField(decimal_places=3, default=0, max_digits=16)),
                ("unit_cost", models.DecimalField(decimal_places=2, max_digits=16, validators=[django.core.validators.MinValueValidator(Decimal("0"))])),
                ("product", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to="operations.product")),
                ("purchase_order", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="lines", to="operations.purchaseorder")),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(fields=("purchase_order", "product"), name="uq_purchase_order_product"),
                    models.CheckConstraint(condition=models.Q(("received_quantity__gte", 0), ("received_quantity__lte", models.F("ordered_quantity"))), name="ck_po_received_range"),
                    models.CheckConstraint(condition=models.Q(("ordered_quantity__gt", 0)), name="ck_po_ordered_positive"),
                    models.CheckConstraint(condition=models.Q(("unit_cost__gte", 0)), name="ck_po_cost_nonnegative"),
                ],
            },
        ),
        migrations.CreateModel(
            name="PurchaseReceipt",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("idempotency_key", models.CharField(max_length=150, unique=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("created_by", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
                ("purchase_order", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="receipts", to="operations.purchaseorder")),
            ],
        ),
        migrations.CreateModel(
            name="PurchaseReceiptLine",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("received_quantity", models.DecimalField(decimal_places=3, max_digits=16, validators=[django.core.validators.MinValueValidator(Decimal("0.001"))])),
                ("purchase_order_line", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="receipt_lines", to="operations.purchaseorderline")),
                ("receipt", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="lines", to="operations.purchasereceipt")),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(fields=("receipt", "purchase_order_line"), name="uq_receipt_po_line"),
                    models.CheckConstraint(condition=models.Q(("received_quantity__gt", 0)), name="ck_receipt_qty_positive"),
                ],
            },
        ),
        migrations.CreateModel(
            name="StockTransfer",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("reference", models.CharField(max_length=64)),
                ("status", models.CharField(choices=[("PENDING", "Pending approval"), ("APPROVED", "Approved"), ("DISPATCHED", "Dispatched"), ("RECEIVED", "Received and reconciled"), ("REJECTED", "Rejected"), ("CANCELLED", "Cancelled")], default="PENDING", max_length=20)),
                ("dispatched_at", models.DateTimeField(blank=True, null=True)),
                ("received_at", models.DateTimeField(blank=True, null=True)),
                ("approved_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="approved_transfers", to=settings.AUTH_USER_MODEL)),
                ("destination", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="incoming_transfers", to="operations.location")),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="transfers", to="operations.organization")),
                ("requested_by", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="requested_transfers", to=settings.AUTH_USER_MODEL)),
                ("source", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="outgoing_transfers", to="operations.location")),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(fields=("organization", "reference"), name="uq_transfer_reference"),
                    models.CheckConstraint(condition=~models.Q(("source", models.F("destination"))), name="ck_transfer_distinct_locations"),
                ],
            },
        ),
        migrations.CreateModel(
            name="StockTransferLine",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("quantity", models.DecimalField(decimal_places=3, max_digits=16, validators=[django.core.validators.MinValueValidator(Decimal("0.001"))])),
                ("received_quantity", models.DecimalField(blank=True, decimal_places=3, max_digits=16, null=True)),
                ("discrepancy_reason", models.TextField(blank=True)),
                ("product", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to="operations.product")),
                ("transfer", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="lines", to="operations.stocktransfer")),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(fields=("transfer", "product"), name="uq_transfer_product"),
                    models.CheckConstraint(condition=models.Q(("quantity__gt", 0)), name="ck_transfer_quantity_positive"),
                    models.CheckConstraint(condition=models.Q(("received_quantity__isnull", True)) | models.Q(("received_quantity__gte", 0), ("received_quantity__lte", models.F("quantity"))), name="ck_transfer_received_range"),
                ],
            },
        ),
        migrations.CreateModel(
            name="StockAdjustment",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("reference", models.CharField(max_length=64)),
                ("reason", models.TextField()),
                ("status", models.CharField(choices=[("PENDING", "Pending approval"), ("APPROVED", "Approved"), ("REJECTED", "Rejected")], default="PENDING", max_length=16)),
                ("created_by", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="stock_adjustments", to=settings.AUTH_USER_MODEL)),
                ("location", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="adjustments", to="operations.location")),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="adjustments", to="operations.organization")),
                ("reviewed_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="reviewed_stock_adjustments", to=settings.AUTH_USER_MODEL)),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("organization", "reference"), name="uq_adjustment_reference")]},
        ),
        migrations.CreateModel(
            name="StockAdjustmentLine",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("quantity_delta", models.DecimalField(decimal_places=3, max_digits=16)),
                ("adjustment", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="lines", to="operations.stockadjustment")),
                ("product", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to="operations.product")),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(fields=("adjustment", "product"), name="uq_adjustment_product"),
                    models.CheckConstraint(condition=~models.Q(("quantity_delta", 0)), name="ck_adjustment_nonzero"),
                ],
            },
        ),
        migrations.CreateModel(
            name="Sale",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("reference", models.CharField(max_length=64)),
                ("status", models.CharField(choices=[("DRAFT", "Draft"), ("COMPLETED", "Completed"), ("VOIDED", "Voided")], default="DRAFT", max_length=16)),
                ("completed_at", models.DateTimeField(blank=True, null=True)),
                ("created_by", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
                ("location", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="sales", to="operations.location")),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="sales", to="operations.organization")),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("organization", "reference"), name="uq_sale_reference")]},
        ),
        migrations.CreateModel(
            name="SaleLine",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("quantity", models.DecimalField(decimal_places=3, max_digits=16, validators=[django.core.validators.MinValueValidator(Decimal("0.001"))])),
                ("unit_price", models.DecimalField(decimal_places=2, max_digits=16, validators=[django.core.validators.MinValueValidator(Decimal("0"))])),
                ("product", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to="operations.product")),
                ("sale", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="lines", to="operations.sale")),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(fields=("sale", "product"), name="uq_sale_product"),
                    models.CheckConstraint(condition=models.Q(("quantity__gt", 0)), name="ck_sale_quantity_positive"),
                    models.CheckConstraint(condition=models.Q(("unit_price__gte", 0)), name="ck_sale_price_nonnegative"),
                ],
            },
        ),
        migrations.CreateModel(
            name="AuditEvent",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("action", models.CharField(max_length=80)),
                ("object_type", models.CharField(max_length=100)),
                ("object_id", models.CharField(max_length=64)),
                ("metadata", models.JSONField(blank=True, default=dict)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("actor", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="audit_events", to="operations.organization")),
            ],
            options={
                "ordering": ("-created_at",),
                "indexes": [models.Index(fields=["organization", "-created_at"], name="op_audit_org_date_idx")],
            },
        ),
    ]
