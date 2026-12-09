from django.urls import path
from rest_framework.routers import DefaultRouter

from .views import (
    AuditEventViewSet, CategoryViewSet, LocationViewSet, OpeningBalanceView,
    OrganizationMembershipListView, ProductViewSet, PurchaseOrderViewSet,
    SaleViewSet, StockAdjustmentViewSet, StockBalanceViewSet,
    StockMovementViewSet, StockTransferViewSet, SupplierViewSet, UnitViewSet,
    CategoryViewSet, LocationListView, ProductViewSet, SaleViewSet,
    StockBalanceViewSet, StockMovementViewSet, SupplierViewSet, UnitViewSet, OrganizationMembershipListView,
)

router = DefaultRouter()
router.register("locations", LocationViewSet, basename="location")
router.register("products", ProductViewSet, basename="product")
router.register("categories", CategoryViewSet, basename="category")
router.register("units", UnitViewSet, basename="unit")
router.register("suppliers", SupplierViewSet, basename="supplier")
router.register("stock", StockBalanceViewSet, basename="stock")
router.register("movements", StockMovementViewSet, basename="movement")
router.register("sales", SaleViewSet, basename="sale")
router.register("purchase-orders", PurchaseOrderViewSet, basename="purchase-order")
router.register("transfers", StockTransferViewSet, basename="transfer")
router.register("adjustments", StockAdjustmentViewSet, basename="adjustment")
router.register("audit-events", AuditEventViewSet, basename="audit-event")

urlpatterns = [
    path("organizations/", OrganizationMembershipListView.as_view(), name="organizations"),
    path("opening-balances/", OpeningBalanceView.as_view(), name="opening-balances"),
    path("locations/", LocationListView.as_view(), name="locations"),
    path("organizations/", OrganizationMembershipListView.as_view(), name="organizations"),
] + router.urls
