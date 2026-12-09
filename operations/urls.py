from django.urls import path
from rest_framework.routers import DefaultRouter

from .views import (
    CategoryViewSet, LocationListView, ProductViewSet, SaleViewSet,
    StockBalanceViewSet, StockMovementViewSet, SupplierViewSet, UnitViewSet, OrganizationMembershipListView,
)

router = DefaultRouter()
router.register("products", ProductViewSet, basename="product")
router.register("categories", CategoryViewSet, basename="category")
router.register("units", UnitViewSet, basename="unit")
router.register("suppliers", SupplierViewSet, basename="supplier")
router.register("stock", StockBalanceViewSet, basename="stock")
router.register("movements", StockMovementViewSet, basename="movement")
router.register("sales", SaleViewSet, basename="sale")

urlpatterns = [
    path("locations/", LocationListView.as_view(), name="locations"),
    path("organizations/", OrganizationMembershipListView.as_view(), name="organizations"),
] + router.urls
