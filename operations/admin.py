from django.contrib import admin

from .models import (
    AuditEvent,
    Category,
    Location,
    Membership,
    OpeningStockImport,
    OpeningStockImportLine,
    Organization,
    Product,
    PurchaseOrder,
    PurchaseOrderLine,
    PurchaseReceipt,
    PurchaseReceiptLine,
    Sale,
    SaleLine,
    StockAdjustment,
    StockAdjustmentLine,
    StockBalance,
    StockMovement,
    StockTransfer,
    StockTransferLine,
    Supplier,
    SupplierProduct,
    UnitOfMeasure,
)


@admin.register(Organization)
class OrganizationAdmin(admin.ModelAdmin):
    list_display = ("name", "slug", "is_active")
    search_fields = ("name", "slug")


@admin.register(Membership)
class MembershipAdmin(admin.ModelAdmin):
    list_display = ("user", "organization", "role", "is_active")
    list_filter = ("role", "is_active", "organization")
    filter_horizontal = ("locations",)


@admin.register(Location)
class LocationAdmin(admin.ModelAdmin):
    list_display = ("name", "code", "organization", "is_active")
    list_filter = ("organization", "is_active")


@admin.register(Product)
class ProductAdmin(admin.ModelAdmin):
    list_display = ("sku", "name", "organization", "category", "unit", "is_active")
    search_fields = ("sku", "name")
    list_filter = ("organization", "category", "is_active")


@admin.register(StockBalance)
class StockBalanceAdmin(admin.ModelAdmin):
    list_display = ("product", "location", "quantity", "updated_at")
    list_filter = ("location",)
    readonly_fields = tuple(field.name for field in StockBalance._meta.fields)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


class ImmutableOperationalAdmin(admin.ModelAdmin):
    def get_readonly_fields(self, request, obj=None):
        return tuple(field.name for field in self.model._meta.fields)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(StockMovement)
class StockMovementAdmin(ImmutableOperationalAdmin):
    list_display = (
        "created_at",
        "product",
        "location",
        "movement_type",
        "quantity_delta",
        "balance_after",
        "created_by",
    )
    list_filter = ("movement_type", "location")
    search_fields = ("reference", "idempotency_key")


for model in (
    Category,
    UnitOfMeasure,
    Supplier,
    SupplierProduct,
    PurchaseOrder,
    PurchaseOrderLine,
    PurchaseReceipt,
    PurchaseReceiptLine,
    StockTransfer,
    StockTransferLine,
    StockAdjustment,
    StockAdjustmentLine,
    OpeningStockImport,
    OpeningStockImportLine,
    Sale,
    SaleLine,
    AuditEvent,
):
    admin.site.register(model)
