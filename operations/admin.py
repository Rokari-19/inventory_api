from django.contrib import admin
from django.core.exceptions import ValidationError

from .models import (
    AuditEvent, Category, Location, Membership, Organization, Product,
    PurchaseOrder, PurchaseOrderLine, PurchaseReceipt, PurchaseReceiptLine,
    Sale, SaleLine, StockAdjustment, StockAdjustmentLine, StockBalance,
    StockMovement, StockTransfer, StockTransferLine, Supplier, SupplierProduct,
    UnitOfMeasure,
)


@admin.register(Organization)
class OrganizationAdmin(admin.ModelAdmin):
    list_display = ("name", "slug", "is_active", "created_at")
    search_fields = ("name", "slug")
    list_filter = ("is_active",)


@admin.register(Membership)
class MembershipAdmin(admin.ModelAdmin):
    list_display = ("user", "organization", "role", "is_active")
    list_filter = ("role", "is_active", "organization")
    search_fields = ("user__username", "organization__name")
    filter_horizontal = ("locations",)

    def save_related(self, request, form, formsets, change):
        super().save_related(request, form, formsets, change)
        if form.instance.locations.exclude(organization=form.instance.organization).exists():
            raise ValidationError("Membership locations must belong to the same organization.")


@admin.register(Location)
class LocationAdmin(admin.ModelAdmin):
    list_display = ("name", "code", "organization", "is_active")
    list_filter = ("organization", "is_active")
    search_fields = ("name", "code")


@admin.register(Product)
class ProductAdmin(admin.ModelAdmin):
    list_display = ("sku", "name", "organization", "category", "unit", "reorder_level", "is_active")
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

    def has_view_permission(self, request, obj=None):
        return request.user.is_active and request.user.is_staff


@admin.register(StockMovement)
class StockMovementAdmin(admin.ModelAdmin):
    list_display = ("created_at", "product", "location", "movement_type", "quantity_delta", "balance_after", "created_by")
    list_filter = ("movement_type", "location")
    search_fields = ("reference", "idempotency_key")
    readonly_fields = tuple(field.name for field in StockMovement._meta.fields)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    def has_view_permission(self, request, obj=None):
        return request.user.is_active and request.user.is_staff


class ImmutableTransactionAdmin(admin.ModelAdmin):
    readonly_fields = "__all__"

    def get_readonly_fields(self, request, obj=None):
        return tuple(field.name for field in self.model._meta.fields)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    def has_view_permission(self, request, obj=None):
        return request.user.is_active and request.user.is_staff


for model in (
    AuditEvent, PurchaseOrder, PurchaseOrderLine, PurchaseReceipt,
    PurchaseReceiptLine, Sale, SaleLine, StockAdjustment,
    StockAdjustmentLine, StockTransfer, StockTransferLine,
):
    admin.site.register(model, ImmutableTransactionAdmin)


for model in (Category, UnitOfMeasure, Supplier, SupplierProduct):
    admin.site.register(model)
