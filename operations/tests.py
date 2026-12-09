from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.exceptions import ValidationError

from .models import (
    AuditEvent, Category, Location, Membership, Organization, Product,
    PurchaseOrder, PurchaseOrderLine, Sale, SaleLine, StockAdjustment,
    StockAdjustmentLine, StockBalance, StockMovement, StockTransfer,
    StockTransferLine, Supplier, UnitOfMeasure,
)
from .services import (
    approve_adjustment, approve_purchase_order, approve_transfer, complete_sale,
    dispatch_transfer, post_opening_balance, post_stock_movement,
    receive_purchase_order, receive_transfer, void_sale,
)


class InventoryFixture(TestCase):
    def setUp(self):
        user_model = get_user_model()
        self.owner = user_model.objects.create_user(username="owner", password="test-password")
        self.storekeeper = user_model.objects.create_user(username="storekeeper", password="test-password")
        self.organization = Organization.objects.create(name="Materials Group", slug="materials")
        self.kubwa = Location.objects.create(
            organization=self.organization, name="Kubwa", code="KUB"
        )
        self.gwarinpa = Location.objects.create(
            organization=self.organization, name="Gwarinpa", code="GWA"
        )
        Membership.objects.create(
            organization=self.organization, user=self.owner, role=Membership.Role.OWNER
        )
        storekeeper_membership = Membership.objects.create(
            organization=self.organization, user=self.storekeeper,
            role=Membership.Role.STOREKEEPER,
        )
        storekeeper_membership.locations.add(self.kubwa)
        self.category = Category.objects.create(organization=self.organization, name="Cement")
        self.unit = UnitOfMeasure.objects.create(
            organization=self.organization, name="Bag", symbol="bag"
        )
        self.product = Product.objects.create(
            organization=self.organization, category=self.category, unit=self.unit,
            sku="CEM-001", name="Cement", reorder_level=Decimal("5"),
        )
        self.supplier = Supplier.objects.create(
            organization=self.organization, name="BuildSupply", phone="+2348000000000"
        )

    def movement(self, *, delta, key, movement_type=StockMovement.Type.OPENING):
        return post_stock_movement(
            product=self.product, location=self.kubwa, quantity_delta=Decimal(delta),
            movement_type=movement_type, user=self.owner, idempotency_key=key,
        )

    def balance(self, location=None):
        return StockBalance.objects.get(
            product=self.product, location=location or self.kubwa
        ).quantity


class StockLedgerTests(InventoryFixture):
    def test_movement_updates_balance_and_ledger(self):
        movement = self.movement(delta="10", key="opening-1")
        self.assertEqual(movement.balance_after, Decimal("10"))
        self.assertEqual(self.balance(), Decimal("10"))

    def test_negative_stock_is_rejected(self):
        with self.assertRaises(ValidationError):
            self.movement(delta="-1", key="sale-1", movement_type=StockMovement.Type.SALE)
        self.assertFalse(StockBalance.objects.filter(product=self.product, location=self.kubwa).exists())

    def test_idempotent_request_does_not_double_post(self):
        first = self.movement(delta="5", key="same-request")
        second = self.movement(delta="5", key="same-request")
        self.assertEqual(first.pk, second.pk)
        self.assertEqual(StockMovement.objects.count(), 1)
        self.assertEqual(self.balance(), Decimal("5"))

    def test_reusing_key_for_different_request_is_rejected(self):
        self.movement(delta="5", key="same-key")
        with self.assertRaises(ValidationError):
            self.movement(delta="7", key="same-key")


class PurchaseOrderWorkflowTests(InventoryFixture):
    def test_partial_receipts_are_idempotent_and_audited(self):
        order = PurchaseOrder.objects.create(
            organization=self.organization, supplier=self.supplier, destination=self.kubwa,
            reference="PO-001", created_by=self.owner,
        )
        line = PurchaseOrderLine.objects.create(
            purchase_order=order, product=self.product, ordered_quantity=Decimal("10"),
            unit_cost=Decimal("5000"),
        )
        approve_purchase_order(purchase_order=order, user=self.owner)

        first = receive_purchase_order(
            purchase_order=order, received_lines={line.pk: Decimal("4")},
            user=self.owner, idempotency_key="receipt-request-001",
        )
        retry = receive_purchase_order(
            purchase_order=order, received_lines={line.pk: Decimal("4")},
            user=self.owner, idempotency_key="receipt-request-001",
        )
        self.assertEqual(first.pk, retry.pk)
        self.assertEqual(self.balance(), Decimal("4"))
        line.refresh_from_db()
        self.assertEqual(line.received_quantity, Decimal("4"))
        order.refresh_from_db()
        self.assertEqual(order.status, PurchaseOrder.Status.PART_RECEIVED)
        self.assertTrue(AuditEvent.objects.filter(action="purchase_order.received").exists())

    def test_receipt_key_cannot_be_reused_with_different_quantities(self):
        order = PurchaseOrder.objects.create(
            organization=self.organization, supplier=self.supplier, destination=self.kubwa,
            reference="PO-002", created_by=self.owner,
        )
        line = PurchaseOrderLine.objects.create(
            purchase_order=order, product=self.product, ordered_quantity=Decimal("10"),
            unit_cost=Decimal("5000"),
        )
        approve_purchase_order(purchase_order=order, user=self.owner)
        receive_purchase_order(
            purchase_order=order, received_lines={line.pk: Decimal("4")},
            user=self.owner, idempotency_key="receipt-same-key",
        )
        with self.assertRaises(ValidationError):
            receive_purchase_order(
                purchase_order=order, received_lines={line.pk: Decimal("3")},
                user=self.owner, idempotency_key="receipt-same-key",
            )


class TransferWorkflowTests(InventoryFixture):
    def test_partial_receipt_requires_reason_and_records_discrepancy(self):
        post_opening_balance(
            product=self.product, location=self.kubwa, quantity=Decimal("10"),
            user=self.owner, idempotency_key="opening-kubwa",
        )
        transfer = StockTransfer.objects.create(
            organization=self.organization, reference="TR-001", source=self.kubwa,
            destination=self.gwarinpa, requested_by=self.owner,
        )
        line = StockTransferLine.objects.create(
            transfer=transfer, product=self.product, quantity=Decimal("6")
        )
        approve_transfer(transfer=transfer, user=self.owner)
        dispatch_transfer(transfer=transfer, user=self.owner)
        self.assertEqual(self.balance(), Decimal("4"))

        with self.assertRaises(ValidationError):
            receive_transfer(
                transfer=transfer, received_quantities={line.pk: Decimal("5")},
                discrepancy_reasons={}, user=self.owner,
            )
        receive_transfer(
            transfer=transfer, received_quantities={line.pk: Decimal("5")},
            discrepancy_reasons={line.pk: "One bag damaged in transit"},
            user=self.owner,
        )
        self.assertEqual(self.balance(self.gwarinpa), Decimal("5"))
        line.refresh_from_db()
        self.assertEqual(line.received_quantity, Decimal("5"))
        self.assertEqual(line.discrepancy_reason, "One bag damaged in transit")
        transfer.refresh_from_db()
        self.assertEqual(transfer.status, StockTransfer.Status.RECEIVED)

    def test_transfer_source_and_destination_must_differ(self):
        with self.assertRaises(Exception):
            StockTransfer.objects.create(
                organization=self.organization, reference="TR-SELF",
                source=self.kubwa, destination=self.kubwa, requested_by=self.owner,
            )


class AdjustmentAndSaleWorkflowTests(InventoryFixture):
    def test_adjustment_requires_approval_before_stock_changes(self):
        post_opening_balance(
            product=self.product, location=self.kubwa, quantity=Decimal("10"),
            user=self.owner, idempotency_key="adjustment-opening",
        )
        adjustment = StockAdjustment.objects.create(
            organization=self.organization, location=self.kubwa,
            reference="ADJ-001", reason="Physical count found two extra bags",
            created_by=self.storekeeper,
        )
        StockAdjustmentLine.objects.create(
            adjustment=adjustment, product=self.product, quantity_delta=Decimal("2")
        )
        self.assertEqual(self.balance(), Decimal("10"))
        approve_adjustment(adjustment=adjustment, user=self.owner)
        self.assertEqual(self.balance(), Decimal("12"))
        self.assertTrue(AuditEvent.objects.filter(action="stock_adjustment.approved").exists())

    def test_sale_void_creates_reversal_instead_of_editing_ledger(self):
        post_opening_balance(
            product=self.product, location=self.kubwa, quantity=Decimal("10"),
            user=self.owner, idempotency_key="sale-opening",
        )
        sale = Sale.objects.create(
            organization=self.organization, location=self.kubwa,
            reference="SO-001", created_by=self.owner,
        )
        SaleLine.objects.create(
            sale=sale, product=self.product, quantity=Decimal("3"),
            unit_price=Decimal("8500"),
        )
        complete_sale(sale=sale, user=self.owner)
        self.assertEqual(self.balance(), Decimal("7"))
        void_sale(sale=sale, user=self.owner, reason="Duplicate point-of-sale transaction")
        self.assertEqual(self.balance(), Decimal("10"))
        self.assertEqual(
            StockMovement.objects.filter(movement_type=StockMovement.Type.REVERSAL).count(), 1
        )
        sale.refresh_from_db()
        self.assertEqual(sale.status, Sale.Status.VOIDED)
