from decimal import Decimal

import django.core.validators
import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models
from django.db.models import F, Q


class Migration(migrations.Migration):
    dependencies = [
        ("operations", "0001_initial"),
    ]

    operations = [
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
        migrations.AlterField(
            model_name="stockmovement",
            name="idempotency_key",
            field=models.CharField(max_length=150, unique=True),
        ),
        migrations.AlterField(
            model_name="stocktransfer",
            name="status",
            field=models.CharField(
                choices=[
                    ("PENDING", "Pending approval"),
                    ("APPROVED", "Approved"),
                    ("DISPATCHED", "Dispatched"),
                    ("RECEIVED", "Received and reconciled"),
                    ("REJECTED", "Rejected"),
                    ("CANCELLED", "Cancelled"),
                ],
                default="PENDING",
                max_length=20,
            ),
        ),
        migrations.AddField(
            model_name="stocktransferline",
            name="discrepancy_reason",
            field=models.TextField(blank=True),
        ),
        migrations.RemoveConstraint(
            model_name="purchaseorderline",
            name="ck_po_received_nonnegative",
        ),
        migrations.AddConstraint(
            model_name="purchaseorderline",
            constraint=models.CheckConstraint(
                condition=Q(received_quantity__gte=0)
                & Q(received_quantity__lte=F("ordered_quantity")),
                name="ck_po_received_range",
            ),
        ),
        migrations.AddConstraint(
            model_name="purchaseorderline",
            constraint=models.CheckConstraint(
                condition=Q(unit_cost__gte=0),
                name="ck_po_cost_nonnegative",
            ),
        ),
        migrations.AddConstraint(
            model_name="purchasereceiptline",
            constraint=models.UniqueConstraint(
                fields=("receipt", "purchase_order_line"),
                name="uq_receipt_po_line",
            ),
        ),
        migrations.AddConstraint(
            model_name="purchasereceiptline",
            constraint=models.CheckConstraint(
                condition=Q(received_quantity__gt=0),
                name="ck_receipt_qty_positive",
            ),
        ),
        migrations.AddConstraint(
            model_name="stockmovement",
            constraint=models.CheckConstraint(
                condition=~Q(quantity_delta=0),
                name="ck_movement_nonzero",
            ),
        ),
        migrations.AddConstraint(
            model_name="saleline",
            constraint=models.CheckConstraint(
                condition=Q(unit_price__gte=0),
                name="ck_sale_price_nonnegative",
            ),
        ),
        migrations.AddConstraint(
            model_name="stocktransferline",
            constraint=models.CheckConstraint(
                condition=Q(received_quantity__isnull=True)
                | (
                    Q(received_quantity__gte=0)
                    & Q(received_quantity__lte=F("quantity"))
                ),
                name="ck_transfer_received_range",
            ),
        ),
        migrations.AddConstraint(
            model_name="stockadjustment",
            constraint=models.UniqueConstraint(
                fields=("organization", "reference"),
                name="uq_adjustment_reference",
            ),
        ),
        migrations.AddConstraint(
            model_name="stockadjustmentline",
            constraint=models.UniqueConstraint(
                fields=("adjustment", "product"),
                name="uq_adjustment_product",
            ),
        ),
        migrations.AddConstraint(
            model_name="stockadjustmentline",
            constraint=models.CheckConstraint(
                condition=~Q(quantity_delta=0),
                name="ck_adjustment_nonzero",
            ),
        ),
        migrations.RemoveIndex(
            model_name="auditevent",
            name="operations__organiz_2e9c75_idx",
        ),
        migrations.AddIndex(
            model_name="auditevent",
            index=models.Index(fields=["organization", "-created_at"], name="op_audit_org_date_idx"),
        ),
        migrations.RemoveIndex(
            model_name="stockbalance",
            name="operations__locatio_bcc55a_idx",
        ),
        migrations.AddIndex(
            model_name="stockbalance",
            index=models.Index(fields=["location", "product"], name="op_stock_loc_prod_idx"),
        ),
        migrations.RemoveIndex(
            model_name="stockmovement",
            name="operations__locatio_00264d_idx",
        ),
        migrations.AddIndex(
            model_name="stockmovement",
            index=models.Index(fields=["location", "product", "-created_at"], name="op_move_loc_prod_date_idx"),
        ),
        migrations.RemoveIndex(
            model_name="stockmovement",
            name="operations__movemen_7cf9b2_idx",
        ),
        migrations.AddIndex(
            model_name="stockmovement",
            index=models.Index(fields=["movement_type", "-created_at"], name="op_move_type_date_idx"),
        ),
        migrations.RemoveIndex(
            model_name="product",
            name="operations__organiz_bf233c_idx",
        ),
        migrations.AddIndex(
            model_name="product",
            index=models.Index(fields=["organization", "name"], name="op_product_org_name_idx"),
        ),
    ]
