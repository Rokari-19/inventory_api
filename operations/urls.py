from rest_framework.routers import DefaultRouter

from .views import (
    CategoryViewSet, ProductViewSet, SaleViewSet, StockBalanceViewSet,
    StockMovementViewSet, SupplierViewSet, UnitViewSet, LocationListView,
)

router = DefaultRouter()
router.register("products", ProductViewSet, basename="product")
router.register("categories", CategoryViewSet, basename="category")
router.register("units", UnitViewSet, basename="unit")
router.register("suppliers", SupplierViewSet, basename="supplier")
router.register("stock", StockBalanceViewSet, basename="stock")
router.register("movements", StockMovementViewSet, basename="movement")
router.register("sales", SaleViewSet, basename="sale")

urlpatterns = router.urls
