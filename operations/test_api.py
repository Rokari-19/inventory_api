from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from .models import (
    Category, Location, Membership, Organization, Product, StockAdjustment,
    UnitOfMeasure,
)


class OperationsAPIAccessTests(TestCase):
    def setUp(self):
        user_model = get_user_model()
        self.owner = user_model.objects.create_user(username="api-owner", password="test-password")
        self.storekeeper = user_model.objects.create_user(username="api-storekeeper", password="test-password")
        self.organization = Organization.objects.create(name="API Materials", slug="api-materials")
        self.location = Location.objects.create(
            organization=self.organization, name="Wuse", code="WUS"
        )
        Membership.objects.create(
            organization=self.organization, user=self.owner, role=Membership.Role.OWNER
        )
        membership = Membership.objects.create(
            organization=self.organization, user=self.storekeeper,
            role=Membership.Role.STOREKEEPER,
        )
        membership.locations.add(self.location)
        self.category = Category.objects.create(organization=self.organization, name="Roofing")
        self.unit = UnitOfMeasure.objects.create(
            organization=self.organization, name="Sheet", symbol="sheet"
        )
        self.product = Product.objects.create(
            organization=self.organization, category=self.category,
            unit=self.unit, sku="ROOF-001", name="Roofing sheet",
        )
        self.client = APIClient()
        self.client.force_authenticate(self.storekeeper)
        self.client.credentials(HTTP_X_ORGANIZATION_ID=str(self.organization.pk))

    def test_storekeeper_only_sees_assigned_locations(self):
        response = self.client.get("/api/v2/operations/locations/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row["id"] for row in response.data["results"]], [self.location.pk])

    def test_organization_header_is_required(self):
        self.client.credentials()
        response = self.client.get("/api/v2/operations/products/")
        self.assertEqual(response.status_code, 403)

    def test_invalid_organization_header_is_forbidden_not_a_server_error(self):
        self.client.credentials(HTTP_X_ORGANIZATION_ID="not-an-id")
        response = self.client.get("/api/v2/operations/products/")
        self.assertEqual(response.status_code, 403)

    def test_storekeeper_can_request_but_not_approve_adjustment(self):
        response = self.client.post("/api/v2/operations/adjustments/", {
            "location": self.location.pk,
            "reference": "ADJ-API-001",
            "reason": "Physical count",
            "lines": [{"product": self.product.pk, "quantity_delta": "2"}],
        }, format="json")
        self.assertEqual(response.status_code, 201)
        adjustment_id = response.data["id"]
        self.assertEqual(response.data["status"], StockAdjustment.Status.PENDING)

        approval = self.client.post(
            f"/api/v2/operations/adjustments/{adjustment_id}/approve/", {}, format="json"
        )
        self.assertEqual(approval.status_code, 403)

    def test_user_cannot_select_another_organizations_products(self):
        other = Organization.objects.create(name="Other", slug="other-materials")
        other_location = Location.objects.create(organization=other, name="Other", code="OTH")
        response = self.client.get(
            "/api/v2/operations/stock/",
            {"location": other_location.pk},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["count"], 0)


    def test_storekeeper_cannot_create_units_through_catalogue_override(self):
        response = self.client.post(
            "/api/v2/operations/units/",
            {"name": "Pallet", "symbol": "plt"},
            format="json",
        )
        self.assertEqual(response.status_code, 403)
