# Generated for inventory transaction workflows.
import django.core.validators
import django.db.models.deletion
from decimal import Decimal
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("operations", "0001_initial"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name="stocktransferline",
            name="discrepancy_reason",
            field=models.TextField(blank=True),
        ),
        migrations.AlterField(
            model_name="stocktransfer",
            name="status",
            field=models.CharField(
                choices=[
                    ("PENDING", "Pending approval"),
                    ("APPROVED", "Approved"),
                    ("DISPATCHED", "Dispatched"),
                    ("RECEIVED", "Received"),
                    ("RECEIVED_WITH_DISCREPANCY", "Received with discrepancy"),
                    ("REJECTED", "Rejected"),
                    ("CANCELLED", "Cancelled"),
                ],
                default="PENDING",
                max_length=30,
            ),
        ),
        migrations.CreateModel(
            name="PurchaseReceipt",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("idempotency_key", models.CharField(max_length=100)),
                ("received_at", models.DateTimeField(auto_now_add=True)),
                ("purchase_order", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="receipts", to="operations.purchaseorder")),
                ("received_by", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
            ],
            options={"ordering": ("-received_at",)},
        ),
        migrations.CreateModel(
            name="PurchaseReceiptLine",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("quantity", models.DecimalField(decimal_places=3, max_digits=16, validators=[django.core.validators.MinValueValidator(Decimal("0.001"))])),
                ("unit_cost", models.DecimalField(decimal_places=2, max_digits=16, validators=[django.core.validators.MinValueValidator(Decimal("0"))])),
                ("purchase_order_line", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="receipt_lines", to="operations.purchaseorderline")),
                ("receipt", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="lines", to="operations.purchasereceipt")),
            ],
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
                ("reviewed_at", models.DateTimeField(blank=True, null=True)),
                ("review_note", models.TextField(blank=True)),
                ("location", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="stock_adjustments", to="operations.location")),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="stock_adjustments", to="operations.organization")),
                ("requested_by", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="requested_stock_adjustments", to=settings.AUTH_USER_MODEL)),
                ("reviewed_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="reviewed_stock_adjustments", to=settings.AUTH_USER_MODEL)),
            ],
            options={"ordering": ("-created_at",)},
        ),
        migrations.CreateModel(
            name="StockAdjustmentLine",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("quantity_delta", models.DecimalField(decimal_places=3, max_digits=16)),
                ("adjustment", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="lines", to="operations.stockadjustment")),
                ("product", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to="operations.product")),
            ],
        ),
        migrations.CreateModel(
            name="OpeningStockImport",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("reference", models.CharField(max_length=64)),
                ("idempotency_key", models.CharField(max_length=100)),
                ("location", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="opening_stock_imports", to="operations.location")),
                ("organization", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="opening_stock_imports", to="operations.organization")),
                ("imported_by", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
            ],
            options={"ordering": ("-created_at",)},
        ),
        migrations.CreateModel(
            name="OpeningStockImportLine",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("quantity", models.DecimalField(decimal_places=3, max_digits=16, validators=[django.core.validators.MinValueValidator(Decimal("0.001"))])),
                ("movement", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT, related_name="opening_import_line", to="operations.stockmovement")),
                ("product", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to="operations.product")),
                ("stock_import", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="lines", to="operations.openingstockimport")),
            ],
        ),
        migrations.AddConstraint(
            model_name="purchasereceipt",
            constraint=models.UniqueConstraint(fields=("purchase_order", "idempotency_key"), name="uq_po_receipt_idempotency"),
        ),
        migrations.AddConstraint(
            model_name="stockadjustment",
            constraint=models.UniqueConstraint(fields=("organization", "reference"), name="uq_adjustment_org_reference"),
        ),
        migrations.AddConstraint(
            model_name="stockadjustmentline",
            constraint=models.UniqueConstraint(fields=("adjustment", "product"), name="uq_adjustment_product"),
        ),
        migrations.AddConstraint(
            model_name="stockadjustmentline",
            constraint=models.CheckConstraint(condition=~models.Q(quantity_delta=0), name="ck_adjustment_delta_nonzero"),
        ),
        migrations.AddConstraint(
            model_name="openingstockimport",
            constraint=models.UniqueConstraint(fields=("organization", "idempotency_key"), name="uq_opening_import_idempotency"),
        ),
        migrations.AddConstraint(
            model_name="openingstockimport",
            constraint=models.UniqueConstraint(fields=("organization", "reference"), name="uq_opening_import_reference"),
        ),
        migrations.AddConstraint(
            model_name="openingstockimportline",
            constraint=models.UniqueConstraint(fields=("stock_import", "product"), name="uq_opening_import_product"),
        ),
    ]
