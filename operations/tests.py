from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase

from .models import Category, Location, Membership, Organization, Product, StockBalance, StockMovement, UnitOfMeasure
from .services import post_stock_movement


class StockLedgerTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user(username="storekeeper", password="test-password")
        self.org = Organization.objects.create(name="Materials Group", slug="materials")
        self.location = Location.objects.create(organization=self.org, name="Kubwa", code="KUB")
        Membership.objects.create(organization=self.org, user=self.user, role=Membership.Role.STOREKEEPER)
        category = Category.objects.create(organization=self.org, name="Cement")
        unit = UnitOfMeasure.objects.create(organization=self.org, name="Bag", symbol="bag")
        self.product = Product.objects.create(
            organization=self.org, category=category, unit=unit, sku="CEM-001", name="Cement",
        )

    def test_movement_updates_balance_and_ledger(self):
        movement = post_stock_movement(
            product=self.product, location=self.location, quantity_delta=Decimal("10"),
            movement_type=StockMovement.Type.OPENING, user=self.user, idempotency_key="opening-1",
        )
        self.assertEqual(movement.balance_after, Decimal("10"))
        self.assertEqual(StockBalance.objects.get(product=self.product, location=self.location).quantity, Decimal("10"))

    def test_negative_stock_is_rejected(self):
        from rest_framework.exceptions import ValidationError
        with self.assertRaises(ValidationError):
            post_stock_movement(
                product=self.product, location=self.location, quantity_delta=Decimal("-1"),
                movement_type=StockMovement.Type.SALE, user=self.user, idempotency_key="sale-1",
            )

    def test_idempotent_request_does_not_double_post(self):
        kwargs = dict(
            product=self.product, location=self.location, quantity_delta=Decimal("5"),
            movement_type=StockMovement.Type.OPENING, user=self.user, idempotency_key="same-request",
        )
        first = post_stock_movement(**kwargs)
        second = post_stock_movement(**kwargs)
        self.assertEqual(first.pk, second.pk)
        self.assertEqual(StockMovement.objects.count(), 1)
