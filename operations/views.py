from rest_framework import generics, permissions, status
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from rest_framework.viewsets import ModelViewSet, ReadOnlyModelViewSet

from .models import (
    AuditEvent, Category, Location, Membership, Product, PurchaseOrder, Sale,
    StockAdjustment, StockBalance, StockMovement, StockTransfer, Supplier, UnitOfMeasure,
)
from .permissions import (
    accessible_locations, ensure_location_access, membership_for, require_role,
)
from .serializers import (
    AdjustmentCreateSerializer, AuditEventSerializer, CategorySerializer,
    LocationSerializer, OpeningBalanceSerializer, OrganizationMembershipSerializer,
    ProductSerializer, PurchaseOrderCreateSerializer, PurchaseOrderSerializer,
    PurchaseReceiptInputSerializer, SaleCreateSerializer, SaleSerializer,
    StockAdjustmentSerializer, StockBalanceSerializer, StockMovementSerializer,
    StockTransferSerializer,
    SupplierSerializer, TransferCreateSerializer, TransferReceiveInputSerializer,
    UnitOfMeasureSerializer,
)
from .services import (
    approve_adjustment, approve_purchase_order, approve_transfer, cancel_purchase_order,
    cancel_transfer, complete_sale, dispatch_transfer, post_opening_balance,
    receive_purchase_order, receive_transfer,
    reject_adjustment, reject_transfer, void_sale, write_audit,
    CategorySerializer, LocationSerializer, ProductSerializer, SaleCreateSerializer,
    StockBalanceSerializer, StockMovementSerializer, SupplierSerializer, UnitOfMeasureSerializer, OrganizationMembershipSerializer
)


class OrganizationMembershipListView(generics.ListAPIView):
    serializer_class = OrganizationMembershipSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def get_queryset(self):
        return Membership.objects.filter(
            user=self.request.user, is_active=True, organization__is_active=True
        ).select_related("organization").prefetch_related("locations")


class OrganizationScopedMixin:
    permission_classes = (permissions.IsAuthenticated,)

    def get_membership(self):
        organization_id = self.request.headers.get("X-Organization-ID")
        if not organization_id:
            raise PermissionDenied("X-Organization-ID is required.")
        try:
            organization_id = int(organization_id)
        except (TypeError, ValueError):
            raise PermissionDenied("X-Organization-ID must be a valid organization ID.")
        membership = Membership.objects.filter(
            user=self.request.user, organization_id=organization_id, is_active=True,
            organization__is_active=True,
        ).select_related("organization").first()
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        return membership

    def get_organization(self):
        return self.get_membership().organization

    def get_locations(self):
        return accessible_locations(self.request.user, self.get_organization())

    def get_serializer_context(self):
        context = super().get_serializer_context()
        context["organization"] = self.get_organization()
        return context

    def require_capability(self, capability):
        return require_role(self.request.user, self.get_organization(), capability)

    def ensure_location(self, location):
        ensure_location_access(self.request.user, self.get_organization(), location)


class CatalogueViewSet(OrganizationScopedMixin, ModelViewSet):
    capability = "manage_catalogue"

    def perform_create(self, serializer):
        self.require_capability(self.capability)
        instance = serializer.save(organization=self.get_organization())
        write_audit(
            organization=self.get_organization(), actor=self.request.user,
            action=f"catalogue.{instance.__class__.__name__.lower()}.created",
            instance=instance,
        )

    def perform_update(self, serializer):
        self.require_capability(self.capability)
        instance = serializer.save()
        write_audit(
            organization=self.get_organization(), actor=self.request.user,
            action=f"catalogue.{instance.__class__.__name__.lower()}.updated",
            instance=instance,
        )

    http_method_names = ("get", "post", "patch", "head", "options")


class ProductViewSet(CatalogueViewSet):
    serializer_class = ProductSerializer

    def get_queryset(self):
        queryset = Product.objects.filter(organization=self.get_organization()).select_related("category", "unit")
        search = self.request.query_params.get("search")
        if search:
            queryset = queryset.filter(name__icontains=search) | queryset.filter(sku__icontains=search)
        category = self.request.query_params.get("category")
        if category:
            queryset = queryset.filter(category_id=category)
        active = self.request.query_params.get("active")
        if active in {"true", "false"}:
            queryset = queryset.filter(is_active=(active == "true"))
        return queryset


class CategoryViewSet(CatalogueViewSet):
    serializer_class = CategorySerializer

    def get_queryset(self):
        return Category.objects.filter(organization=self.get_organization())


class UnitViewSet(CatalogueViewSet):
    serializer_class = UnitOfMeasureSerializer

    def get_queryset(self):
        return UnitOfMeasure.objects.filter(organization=self.get_organization())

    def perform_create(self, serializer):
        serializer.save(organization=self.get_organization())

class OrganizationMembershipListView(generics.ListAPIView):
    serializer_class = OrganizationMembershipSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def get_queryset(self):
        return (
            Membership.objects
            .filter(
                user=self.request.user,
                is_active=True,
                organization__is_active=True,
            )
            .select_related("organization")
            .prefetch_related(
                "locations",
                "organization__locations",
            )
            .order_by("organization__name")
        )

class SupplierViewSet(CatalogueViewSet):
    serializer_class = SupplierSerializer

    def get_queryset(self):
        queryset = Supplier.objects.filter(organization=self.get_organization())
        search = self.request.query_params.get("search")
        return queryset.filter(name__icontains=search) if search else queryset


class LocationViewSet(OrganizationScopedMixin, ReadOnlyModelViewSet):
    http_method_names = ("get", "head", "options")
    serializer_class = LocationSerializer

    def get_queryset(self):
        return self.get_locations().filter(organization=self.get_organization())


class StockBalanceViewSet(OrganizationScopedMixin, ReadOnlyModelViewSet):
    serializer_class = StockBalanceSerializer

    def get_queryset(self):
        queryset = StockBalance.objects.filter(
            product__organization=self.get_organization(), location__in=self.get_locations()
        ).select_related("product", "product__unit", "location")
        location = self.request.query_params.get("location")
        if location:
            queryset = queryset.filter(location_id=location)
        product = self.request.query_params.get("product")
        if product:
            queryset = queryset.filter(product_id=product)
        low = self.request.query_params.get("low_stock")
        if low == "true":
            from django.db.models import F
            queryset = queryset.filter(quantity__lte=F("product__reorder_level"))
        return queryset


class StockMovementViewSet(OrganizationScopedMixin, ReadOnlyModelViewSet):
    serializer_class = StockMovementSerializer

    def get_queryset(self):
        queryset = StockMovement.objects.filter(
            product__organization=self.get_organization(), location__in=self.get_locations()
        ).select_related("product", "location", "created_by")
        for param, field in (("location", "location_id"), ("product", "product_id"),
                             ("movement_type", "movement_type")):
            value = self.request.query_params.get(param)
            if value:
                queryset = queryset.filter(**{field: value})
        return queryset


class SaleViewSet(OrganizationScopedMixin, ModelViewSet):
    http_method_names = ("get", "post", "head", "options")

    def get_queryset(self):
        queryset = Sale.objects.filter(
            organization=self.get_organization(), location__in=self.get_locations()
        ).select_related("location", "created_by").prefetch_related("lines__product", "lines__product__unit")
        sale_status = self.request.query_params.get("status")
        if sale_status:
            queryset = queryset.filter(status=sale_status.upper())
        return queryset

    def get_serializer_class(self):
        return SaleCreateSerializer if self.action == "create" else SaleSerializer

    def perform_create(self, serializer):
        self.require_capability("sell")
        self.ensure_location(serializer.validated_data["location"])
        sale = serializer.save()
        write_audit(
            organization=sale.organization, actor=self.request.user, action="sale.created",
            instance=sale, metadata={"location_id": sale.location_id},
        )

    @action(detail=True, methods=("post",), url_path="complete")
    def complete(self, request, pk=None):
        sale = self.get_object()
        complete_sale(sale=sale, user=request.user)
        sale.refresh_from_db()
        return Response(SaleSerializer(sale, context=self.get_serializer_context()).data)

    @action(detail=True, methods=("post",), url_path="void")
    def void(self, request, pk=None):
        sale = self.get_object()
        reason = str(request.data.get("reason", "")).strip()
        if not reason:
            return Response({"reason": "A reason is required."}, status=status.HTTP_400_BAD_REQUEST)
        void_sale(sale=sale, user=request.user, reason=reason)
        sale.refresh_from_db()
        return Response(SaleSerializer(sale, context=self.get_serializer_context()).data)


class PurchaseOrderViewSet(OrganizationScopedMixin, ModelViewSet):
    http_method_names = ("get", "post", "head", "options")

    def get_queryset(self):
        queryset = PurchaseOrder.objects.filter(
            organization=self.get_organization(), destination__in=self.get_locations()
        ).select_related("supplier", "destination", "created_by").prefetch_related("lines__product", "lines__product__unit")
        order_status = self.request.query_params.get("status")
        if order_status:
            queryset = queryset.filter(status=order_status.upper())
        return queryset

    def get_serializer_class(self):
        return PurchaseOrderCreateSerializer if self.action == "create" else PurchaseOrderSerializer

    def perform_create(self, serializer):
        self.require_capability("manage_purchasing")
        self.ensure_location(serializer.validated_data["destination"])
        order = serializer.save()
        write_audit(
            organization=order.organization, actor=self.request.user, action="purchase_order.created",
            instance=order, metadata={"location_id": order.destination_id},
        )

    @action(detail=True, methods=("post",), url_path="approve")
    def approve(self, request, pk=None):
        order = approve_purchase_order(purchase_order=self.get_object(), user=request.user)
        return Response(PurchaseOrderSerializer(order, context=self.get_serializer_context()).data)

    @action(detail=True, methods=("post",), url_path="receive")
    def receive(self, request, pk=None):
        serializer = PurchaseReceiptInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        order = self.get_object()
        received_lines = {line["line"]: line["quantity"] for line in serializer.validated_data["lines"]}
        receipt = receive_purchase_order(
            purchase_order=order,
            received_lines=received_lines,
            user=request.user,
            idempotency_key=serializer.validated_data["idempotency_key"],
        )
        order.refresh_from_db()
        return Response({
            "receipt_id": receipt.pk,
            "idempotency_key": receipt.idempotency_key,
            "purchase_order": PurchaseOrderSerializer(order, context=self.get_serializer_context()).data,
        })

    @action(detail=True, methods=("post",), url_path="cancel")
    def cancel(self, request, pk=None):
        order = cancel_purchase_order(purchase_order=self.get_object(), user=request.user)
        return Response(PurchaseOrderSerializer(order, context=self.get_serializer_context()).data)


class StockTransferViewSet(OrganizationScopedMixin, ModelViewSet):
    http_method_names = ("get", "post", "head", "options")

    def get_queryset(self):
        locations = self.get_locations()
        from django.db.models import Q
        queryset = StockTransfer.objects.filter(organization=self.get_organization()).filter(
            Q(source__in=locations) | Q(destination__in=locations)
        )
        transfer_status = self.request.query_params.get("status")
        if transfer_status:
            queryset = queryset.filter(status=transfer_status.upper())
        return queryset.select_related("source", "destination", "requested_by").prefetch_related("lines__product")

    def get_serializer_class(self):
        return TransferCreateSerializer if self.action == "create" else StockTransferSerializer

    def perform_create(self, serializer):
        self.require_capability("manage_transfers")
        self.ensure_location(serializer.validated_data["source"])
        self.ensure_location(serializer.validated_data["destination"])
        transfer = serializer.save()
        write_audit(
            organization=transfer.organization, actor=self.request.user, action="transfer.created",
            instance=transfer, metadata={"source_location_id": transfer.source_id, "destination_location_id": transfer.destination_id},
        )

    @action(detail=True, methods=("post",), url_path="approve")
    def approve(self, request, pk=None):
        transfer = approve_transfer(transfer=self.get_object(), user=request.user)
        return Response(StockTransferSerializer(transfer, context=self.get_serializer_context()).data)

    @action(detail=True, methods=("post",), url_path="reject")
    def reject(self, request, pk=None):
        reason = str(request.data.get("reason", "")).strip()
        if not reason:
            return Response({"reason": "A reason is required."}, status=status.HTTP_400_BAD_REQUEST)
        transfer = reject_transfer(transfer=self.get_object(), user=request.user, reason=reason)
        return Response(StockTransferSerializer(transfer, context=self.get_serializer_context()).data)

    @action(detail=True, methods=("post",), url_path="dispatch")
    def dispatch(self, request, pk=None):
        transfer = dispatch_transfer(transfer=self.get_object(), user=request.user)
        return Response(StockTransferSerializer(transfer, context=self.get_serializer_context()).data)

    @action(detail=True, methods=("post",), url_path="cancel")
    def cancel(self, request, pk=None):
        reason = str(request.data.get("reason", "")).strip()
        if not reason:
            return Response({"reason": "A reason is required."}, status=status.HTTP_400_BAD_REQUEST)
        transfer = cancel_transfer(transfer=self.get_object(), user=request.user, reason=reason)
        return Response(StockTransferSerializer(transfer, context=self.get_serializer_context()).data)

    @action(detail=True, methods=("post",), url_path="receive")
    def receive(self, request, pk=None):
        serializer = TransferReceiveInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        lines = {line["line"]: line["received_quantity"] for line in serializer.validated_data["lines"]}
        reasons = {line["line"]: line.get("discrepancy_reason", "") for line in serializer.validated_data["lines"]}
        transfer = receive_transfer(
            transfer=self.get_object(), received_quantities=lines,
            discrepancy_reasons=reasons, user=request.user,
        )
        return Response(StockTransferSerializer(transfer, context=self.get_serializer_context()).data)


class StockAdjustmentViewSet(OrganizationScopedMixin, ModelViewSet):
    http_method_names = ("get", "post", "head", "options")

    def get_queryset(self):
        queryset = StockAdjustment.objects.filter(
            organization=self.get_organization(), location__in=self.get_locations()
        ).select_related("location", "created_by", "reviewed_by").prefetch_related("lines__product")
        adjustment_status = self.request.query_params.get("status")
        return queryset.filter(status=adjustment_status.upper()) if adjustment_status else queryset

    def get_serializer_class(self):
        return AdjustmentCreateSerializer if self.action == "create" else StockAdjustmentSerializer

    def perform_create(self, serializer):
        self.require_capability("create_adjustments")
        self.ensure_location(serializer.validated_data["location"])
        adjustment = serializer.save()
        write_audit(
            organization=adjustment.organization, actor=self.request.user, action="stock_adjustment.requested",
            instance=adjustment, metadata={"location_id": adjustment.location_id, "reason": adjustment.reason},
        )

    @action(detail=True, methods=("post",), url_path="approve")
    def approve(self, request, pk=None):
        adjustment = approve_adjustment(adjustment=self.get_object(), user=request.user)
        return Response(StockAdjustmentSerializer(adjustment, context=self.get_serializer_context()).data)

    @action(detail=True, methods=("post",), url_path="reject")
    def reject(self, request, pk=None):
        reason = str(request.data.get("reason", "")).strip()
        if not reason:
            return Response({"reason": "A reason is required."}, status=status.HTTP_400_BAD_REQUEST)
        adjustment = reject_adjustment(adjustment=self.get_object(), user=request.user, reason=reason)
        return Response(StockAdjustmentSerializer(adjustment, context=self.get_serializer_context()).data)


class OpeningBalanceView(generics.GenericAPIView):
    serializer_class = OpeningBalanceSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def post(self, request):
        organization_id = request.headers.get("X-Organization-ID")
        try:
            organization_id = int(organization_id)
        except (TypeError, ValueError):
            raise PermissionDenied("X-Organization-ID must be a valid organization ID.")
        membership = membership_for(request.user, organization_id)
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        require_role(request.user, membership.organization, "manage_adjustments")
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        product = serializer.validated_data["product"]
        location = serializer.validated_data["location"]
        if product.organization_id != membership.organization_id:
            raise PermissionDenied("Product does not belong to the active organization.")
        ensure_location_access(request.user, membership.organization, location)
        movement = post_opening_balance(
            product=product, location=location, quantity=serializer.validated_data["quantity"],
            user=request.user, idempotency_key=serializer.validated_data["idempotency_key"],
        )
        return Response(StockMovementSerializer(movement).data, status=status.HTTP_201_CREATED)


class AuditEventViewSet(OrganizationScopedMixin, ReadOnlyModelViewSet):
    serializer_class = AuditEventSerializer

    def get_queryset(self):
        locations = self.get_locations()
        organization = self.get_organization()
        # Stock records and branch-level documents are only visible to assigned locations.
        # Organization-wide configuration and membership changes remain admin-only.
        if self.get_membership().role in {Membership.Role.OWNER, Membership.Role.ADMIN}:
            queryset = AuditEvent.objects.filter(organization=organization)
        else:
            from django.db.models import Q
            location_ids = list(locations.values_list("id", flat=True))
            queryset = AuditEvent.objects.filter(organization=organization).filter(
                Q(metadata__location_id__in=location_ids)
                | Q(metadata__source_location_id__in=location_ids)
                | Q(metadata__destination_location_id__in=location_ids)
            )
        action_name = self.request.query_params.get("action")
        return queryset.filter(action=action_name) if action_name else queryset
