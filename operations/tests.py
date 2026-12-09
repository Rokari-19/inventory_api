from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Barrier

from django.contrib.auth import get_user_model
from django.db import close_old_connections, connection
from django.db.models import Sum
from django.test import TestCase, TransactionTestCase
from rest_framework.exceptions import ValidationError

from .models import (
    Category, Location, Membership, Organization, Product, PurchaseOrder,
    PurchaseOrderLine, Sale, StockAdjustment, StockBalance, StockMovement,
    StockTransfer, StockTransferLine, Supplier, UnitOfMeasure,
)
from .services import (
    approve_purchase_order, approve_transfer, dispatch_transfer,
    import_opening_stock, post_stock_movement, receive_purchase_order,
    receive_transfer, request_stock_adjustment, review_stock_adjustment,
)


class WorkflowFixture(TestCase):
    def setUp(self):
        User = get_user_model()
        self.requester = User.objects.create_user(username="requester", password="test-pass")
        self.manager = User.objects.create_user(username="manager", password="test-pass")
        self.org = Organization.objects.create(name="Materials Group", slug="materials")
        self.source = Location.objects.create(organization=self.org, name="Kubwa", code="KUB")
        self.destination = Location.objects.create(organization=self.org, name="Gwarinpa", code="GWA")
        requester_membership = Membership.objects.create(
            organization=self.org, user=self.requester, role=Membership.Role.STOREKEEPER,
        )
        requester_membership.locations.add(self.source, self.destination)
        manager_membership = Membership.objects.create(
            organization=self.org, user=self.manager, role=Membership.Role.MANAGER,
        )
        manager_membership.locations.add(self.source, self.destination)
        self.category = Category.objects.create(organization=self.org, name="Cement")
        self.unit = UnitOfMeasure.objects.create(organization=self.org, name="Bag", symbol="bag")
        self.product = Product.objects.create(
            organization=self.org, category=self.category, unit=self.unit,
            sku="CEM-001", name="Cement",
        )
        self.supplier = Supplier.objects.create(organization=self.org, name="Supplier A")

    def seed(self, quantity=Decimal("20")):
        return post_stock_movement(
            product=self.product, location=self.source, quantity_delta=quantity,
            movement_type=StockMovement.Type.OPENING, user=self.manager,
            idempotency_key=f"seed:{self.source.pk}:{quantity}",
        )


class PurchaseReceivingWorkflowTests(WorkflowFixture):
    def test_partial_receipts_are_recorded_and_idempotent(self):
        order = PurchaseOrder.objects.create(
            organization=self.org, supplier=self.supplier, destination=self.destination,
            reference="PO-100", created_by=self.requester,
        )
        line = PurchaseOrderLine.objects.create(
            purchase_order=order, product=self.product,
            ordered_quantity=Decimal("12"), unit_cost=Decimal("4500"),
        )
        approve_purchase_order(purchase_order=order, user=self.manager)

        receipt = receive_purchase_order(
            purchase_order=order, received_lines={line.pk: Decimal("5")},
            user=self.requester, idempotency_key="delivery-1",
        )
        self.assertEqual(receipt.lines.get().quantity, Decimal("5"))
        self.assertEqual(receive_purchase_order(
            purchase_order=order, received_lines={line.pk: Decimal("5")},
            user=self.requester, idempotency_key="delivery-1",
        ).pk, receipt.pk)
        order.refresh_from_db()
        line.refresh_from_db()
        self.assertEqual(order.status, PurchaseOrder.Status.PART_RECEIVED)
        self.assertEqual(line.received_quantity, Decimal("5"))
        self.assertEqual(StockBalance.objects.get(product=self.product, location=self.destination).quantity, Decimal("5"))

        receive_purchase_order(
            purchase_order=order, received_lines={line.pk: Decimal("7")},
            user=self.requester, idempotency_key="delivery-2",
        )
        order.refresh_from_db()
        self.assertEqual(order.status, PurchaseOrder.Status.RECEIVED)
        self.assertEqual(StockBalance.objects.get(product=self.product, location=self.destination).quantity, Decimal("12"))

    def test_creator_cannot_approve_purchase_order(self):
        order = PurchaseOrder.objects.create(
            organization=self.org, supplier=self.supplier, destination=self.destination,
            reference="PO-101", created_by=self.manager,
        )
        PurchaseOrderLine.objects.create(
            purchase_order=order, product=self.product,
            ordered_quantity=Decimal("1"), unit_cost=Decimal("1"),
        )
        with self.assertRaises(ValidationError):
            approve_purchase_order(purchase_order=order, user=self.manager)


class TransferWorkflowTests(WorkflowFixture):
    def test_transfer_approval_dispatch_and_short_delivery(self):
        self.seed()
        transfer = StockTransfer.objects.create(
            organization=self.org, reference="TR-100", source=self.source,
            destination=self.destination, requested_by=self.requester,
        )
        line = StockTransferLine.objects.create(
            transfer=transfer, product=self.product, quantity=Decimal("8"),
        )
        approve_transfer(transfer=transfer, user=self.manager)
        dispatch_transfer(transfer=transfer, user=self.requester)
        transfer.refresh_from_db()
        self.assertEqual(transfer.status, StockTransfer.Status.DISPATCHED)
        self.assertEqual(StockBalance.objects.get(product=self.product, location=self.source).quantity, Decimal("12"))

        receive_transfer(
            transfer=transfer,
            received_quantities={str(line.pk): Decimal("6")},
            discrepancy_reasons={str(line.pk): "Two bags damaged in transit"},
            user=self.requester,
        )
        transfer.refresh_from_db()
        line.refresh_from_db()
        self.assertEqual(transfer.status, StockTransfer.Status.RECEIVED_WITH_DISCREPANCY)
        self.assertEqual(line.received_quantity, Decimal("6"))
        self.assertEqual(line.discrepancy_reason, "Two bags damaged in transit")
        self.assertEqual(StockBalance.objects.get(product=self.product, location=self.destination).quantity, Decimal("6"))

    def test_short_delivery_without_reason_is_rejected_atomically(self):
        self.seed()
        transfer = StockTransfer.objects.create(
            organization=self.org, reference="TR-101", source=self.source,
            destination=self.destination, requested_by=self.requester,
            status=StockTransfer.Status.DISPATCHED,
        )
        line = StockTransferLine.objects.create(
            transfer=transfer, product=self.product, quantity=Decimal("2"),
        )
        with self.assertRaises(ValidationError):
            receive_transfer(
                transfer=transfer, received_quantities={str(line.pk): Decimal("1")},
                discrepancy_reasons={}, user=self.requester,
            )
        transfer.refresh_from_db()
        self.assertEqual(transfer.status, StockTransfer.Status.DISPATCHED)
        self.assertFalse(StockBalance.objects.filter(product=self.product, location=self.destination).exists())


class StockAdjustmentWorkflowTests(WorkflowFixture):
    def test_adjustment_requires_independent_approval(self):
        self.seed()
        adjustment = request_stock_adjustment(
            organization=self.org, location=self.source, reference="ADJ-100",
            reason="Physical count found two fewer bags", user=self.requester,
            lines=[{"product": self.product, "quantity_delta": Decimal("-2")}],
        )
        with self.assertRaises(ValidationError):
            review_stock_adjustment(adjustment=adjustment, user=self.requester, approve=True)
        review_stock_adjustment(
            adjustment=adjustment, user=self.manager, approve=True, review_note="Count verified",
        )
        adjustment.refresh_from_db()
        self.assertEqual(adjustment.status, StockAdjustment.Status.APPROVED)
        self.assertEqual(StockBalance.objects.get(product=self.product, location=self.source).quantity, Decimal("18"))

    def test_rejected_adjustment_does_not_change_stock(self):
        self.seed()
        adjustment = request_stock_adjustment(
            organization=self.org, location=self.source, reference="ADJ-101",
            reason="Count variance", user=self.requester,
            lines=[{"product": self.product, "quantity_delta": Decimal("3")}],
        )
        review_stock_adjustment(
            adjustment=adjustment, user=self.manager, approve=False, review_note="Recount required",
        )
        self.assertEqual(StockBalance.objects.get(product=self.product, location=self.source).quantity, Decimal("20"))


class OpeningStockImportTests(WorkflowFixture):
    def test_opening_import_is_one_time_and_idempotent(self):
        imported = import_opening_stock(
            organization=self.org, location=self.destination, reference="OPEN-100",
            idempotency_key="opening-upload-1",
            rows=[{"product": self.product, "quantity": Decimal("45")}],
            user=self.manager,
        )
        retried = import_opening_stock(
            organization=self.org, location=self.destination, reference="OPEN-100",
            idempotency_key="opening-upload-1",
            rows=[{"product": self.product, "quantity": Decimal("45")}],
            user=self.manager,
        )
        self.assertEqual(imported.pk, retried.pk)
        self.assertEqual(StockBalance.objects.get(product=self.product, location=self.destination).quantity, Decimal("45"))
        with self.assertRaises(ValidationError):
            import_opening_stock(
                organization=self.org, location=self.destination, reference="OPEN-101",
                idempotency_key="opening-upload-2",
                rows=[{"product": self.product, "quantity": Decimal("10")}],
                user=self.manager,
            )


class PostgreSQLConcurrentStockTests(TransactionTestCase):
    reset_sequences = True

    def setUp(self):
        User = get_user_model()
        self.user = User.objects.create_user(username="concurrent", password="test-pass")
        self.org = Organization.objects.create(name="Concurrency Org", slug="concurrency-org")
        self.location = Location.objects.create(organization=self.org, name="Main", code="MAIN")
        membership = Membership.objects.create(
            organization=self.org, user=self.user, role=Membership.Role.MANAGER,
        )
        membership.locations.add(self.location)
        category = Category.objects.create(organization=self.org, name="Aggregate")
        unit = UnitOfMeasure.objects.create(organization=self.org, name="Tonne", symbol="t")
        self.product = Product.objects.create(
            organization=self.org, category=category, unit=unit, sku="AGG-1", name="Aggregate",
        )
        post_stock_movement(
            product=self.product, location=self.location, quantity_delta=Decimal("10"),
            movement_type=StockMovement.Type.OPENING, user=self.user, idempotency_key="concurrency-seed",
        )

    def test_two_concurrent_sales_cannot_oversell(self):
        if connection.vendor != "postgresql":
            self.skipTest("This concurrency guarantee is verified on PostgreSQL only.")
        barrier = Barrier(2)

        def sell(key):
            close_old_connections()
            try:
                product = Product.objects.get(pk=self.product.pk)
                location = Location.objects.get(pk=self.location.pk)
                user = get_user_model().objects.get(pk=self.user.pk)
                barrier.wait(timeout=10)
                try:
                    post_stock_movement(
                        product=product, location=location, quantity_delta=Decimal("-7"),
                        movement_type=StockMovement.Type.SALE, user=user, idempotency_key=key,
                    )
                    return "posted"
                except ValidationError:
                    return "rejected"
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(sell, ("concurrent-sale-a", "concurrent-sale-b")))

        self.assertCountEqual(outcomes, ["posted", "rejected"])
        balance = StockBalance.objects.get(product=self.product, location=self.location)
        self.assertEqual(balance.quantity, Decimal("3.000"))
        self.assertEqual(
            StockMovement.objects.filter(product=self.product, location=self.location).aggregate(
                total=Sum("quantity_delta")
            )["total"],
            Decimal("3"),
        )

    def test_concurrent_retry_with_same_key_posts_once(self):
        if connection.vendor != "postgresql":
            self.skipTest("This concurrency guarantee is verified on PostgreSQL only.")
        barrier = Barrier(2)

        def post():
            close_old_connections()
            try:
                product = Product.objects.get(pk=self.product.pk)
                location = Location.objects.get(pk=self.location.pk)
                user = get_user_model().objects.get(pk=self.user.pk)
                barrier.wait(timeout=10)
                return post_stock_movement(
                    product=product, location=location, quantity_delta=Decimal("2"),
                    movement_type=StockMovement.Type.ADJUSTMENT_IN, user=user,
                    idempotency_key="same-concurrent-idempotency-key",
                ).pk
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            ids = list(pool.map(lambda _: post(), range(2)))
        self.assertEqual(ids[0], ids[1])
        self.assertEqual(
            StockMovement.objects.filter(idempotency_key="same-concurrent-idempotency-key").count(), 1,
        )
        self.assertEqual(StockBalance.objects.get(product=self.product, location=self.location).quantity, Decimal("12"))
