from django.urls import path
from rest_framework.routers import DefaultRouter

from .views import (
    CategoryViewSet, LocationListView, OpeningStockImportView, ProductViewSet,
    PurchaseOrderViewSet, PurchaseReceiptViewSet, SaleViewSet, StockAdjustmentViewSet,
    StockBalanceViewSet, StockMovementViewSet, StockTransferViewSet, SupplierViewSet,
    UnitViewSet, OrganizationMembershipListView,
)

router = DefaultRouter()
router.register("products", ProductViewSet, basename="product")
router.register("categories", CategoryViewSet, basename="category")
router.register("units", UnitViewSet, basename="unit")
router.register("suppliers", SupplierViewSet, basename="supplier")
router.register("stock", StockBalanceViewSet, basename="stock")
router.register("movements", StockMovementViewSet, basename="movement")
router.register("sales", SaleViewSet, basename="sale")
router.register("purchase-orders", PurchaseOrderViewSet, basename="purchase-order")
router.register("purchase-receipts", PurchaseReceiptViewSet, basename="purchase-receipt")
router.register("transfers", StockTransferViewSet, basename="transfer")
router.register("adjustments", StockAdjustmentViewSet, basename="adjustment")

urlpatterns = [
    path("locations/", LocationListView.as_view(), name="locations"),
    path("organizations/", OrganizationMembershipListView.as_view(), name="organizations"),
    path("opening-stock-imports/", OpeningStockImportView.as_view(), name="opening-stock-imports"),
] + router.urls
