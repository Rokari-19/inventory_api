# Generated for inventory transaction workflow constraints.
from django.db import migrations, models
from django.db.models import F


def backfill_transfer_discrepancy_reasons(apps, schema_editor):
    TransferLine = apps.get_model("operations", "StockTransferLine")
    TransferLine.objects.filter(
        received_quantity__isnull=False,
        received_quantity__lt=F("quantity"),
        discrepancy_reason="",
    ).update(discrepancy_reason="Legacy short receipt; reason was not recorded.")



class Migration(migrations.Migration):
    dependencies = [("operations", "0002_transaction_workflows")]

    operations = [
        migrations.RunPython(backfill_transfer_discrepancy_reasons, migrations.RunPython.noop),
        migrations.AddConstraint(
            model_name="purchaseorderline",
            constraint=models.CheckConstraint(
                condition=models.Q(received_quantity__lte=models.F("ordered_quantity")),
                name="ck_po_received_lte_ordered",
            ),
        ),
        migrations.AddConstraint(
            model_name="stocktransferline",
            constraint=models.CheckConstraint(
                condition=models.Q(received_quantity__isnull=True) | (
                    models.Q(received_quantity__gte=0) & models.Q(received_quantity__lte=models.F("quantity"))
                ),
                name="ck_transfer_received_within_dispatched",
            ),
        ),
        migrations.AddConstraint(
            model_name="stocktransferline",
            constraint=models.CheckConstraint(
                condition=models.Q(received_quantity__isnull=True) | models.Q(received_quantity=models.F("quantity")) | ~models.Q(discrepancy_reason=""),
                name="ck_transfer_discrepancy_has_reason",
            ),
        ),
    ]
