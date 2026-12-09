import csv
from decimal import Decimal, InvalidOperation
from django.db.models import Q
from rest_framework import generics, permissions, status
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.viewsets import ModelViewSet, ReadOnlyModelViewSet

from .models import (
    Category, Location, Membership, OpeningStockImport, Product, PurchaseOrder,
    PurchaseReceipt, Sale, StockAdjustment, StockBalance, StockMovement,
    StockTransfer, Supplier, UnitOfMeasure,
)
from .permissions import accessible_locations, membership_for
from .serializers import (
    CategorySerializer, LocationSerializer, OrganizationMembershipSerializer,
    OpeningStockImportReadSerializer, OpeningStockImportSerializer, ProductSerializer,
    PurchaseOrderCreateSerializer, PurchaseOrderReadSerializer, PurchaseReceiptSerializer,
    ReceivePurchaseOrderSerializer, SaleCreateSerializer, SaleReadSerializer,
    StockAdjustmentCreateSerializer, StockAdjustmentReadSerializer,
    StockBalanceSerializer, StockMovementSerializer, StockTransferCreateSerializer,
    StockTransferReadSerializer, SupplierSerializer, TransferReceiptSerializer,
    UnitOfMeasureSerializer,
)
from .services import (
    approve_purchase_order, approve_transfer, cancel_purchase_order, cancel_transfer,
    complete_sale, dispatch_transfer, import_opening_stock, receive_purchase_order,
    receive_transfer, reject_transfer, review_stock_adjustment,
)


class OrganizationScopedViewSet(ModelViewSet):
    permission_classes = (permissions.IsAuthenticated,)

    def get_organization(self):
        organization_id = self.request.headers.get("X-Organization-ID")
        if not organization_id:
            raise PermissionDenied("X-Organization-ID is required.")
        membership = Membership.objects.filter(
            user=self.request.user, organization_id=organization_id, is_active=True,
            organization__is_active=True,
        ).select_related("organization").first()
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        return membership.organization

    def get_serializer_context(self):
        context = super().get_serializer_context()
        context["organization"] = self.get_organization()
        return context

    def get_accessible_locations(self):
        return accessible_locations(self.request.user, self.get_organization())


class ProductViewSet(OrganizationScopedViewSet):
    serializer_class = ProductSerializer

    def get_queryset(self):
        return Product.objects.filter(organization=self.get_organization()).select_related("category", "unit")

    def perform_create(self, serializer):
        serializer.save(organization=self.get_organization())


class CategoryViewSet(OrganizationScopedViewSet):
    serializer_class = CategorySerializer

    def get_queryset(self):
        return Category.objects.filter(organization=self.get_organization())

    def perform_create(self, serializer):
        serializer.save(organization=self.get_organization())


class UnitViewSet(OrganizationScopedViewSet):
    serializer_class = UnitOfMeasureSerializer

    def get_queryset(self):
        return UnitOfMeasure.objects.filter(organization=self.get_organization())

    def perform_create(self, serializer):
        serializer.save(organization=self.get_organization())


class SupplierViewSet(OrganizationScopedViewSet):
    serializer_class = SupplierSerializer

    def get_queryset(self):
        return Supplier.objects.filter(organization=self.get_organization())

    def perform_create(self, serializer):
        serializer.save(organization=self.get_organization())


class OrganizationMembershipListView(generics.ListAPIView):
    serializer_class = OrganizationMembershipSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def get_queryset(self):
        return Membership.objects.filter(
            user=self.request.user, is_active=True, organization__is_active=True,
        ).select_related("organization").prefetch_related(
            "locations", "organization__locations",
        ).order_by("organization__name")


class LocationListView(generics.ListAPIView):
    serializer_class = LocationSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def get_queryset(self):
        organization_id = self.request.headers.get("X-Organization-ID")
        membership = Membership.objects.filter(
            user=self.request.user, organization_id=organization_id,
            is_active=True, organization__is_active=True,
        ).select_related("organization").first()
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        return accessible_locations(self.request.user, membership.organization)


class StockBalanceViewSet(ReadOnlyModelViewSet):
    serializer_class = StockBalanceSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def get_queryset(self):
        organization_id = self.request.headers.get("X-Organization-ID")
        membership = Membership.objects.filter(
            user=self.request.user, organization_id=organization_id,
            is_active=True, organization__is_active=True,
        ).select_related("organization").first()
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        return StockBalance.objects.filter(
            product__organization=membership.organization,
            location__in=accessible_locations(self.request.user, membership.organization),
        ).select_related("product", "location")


class StockMovementViewSet(ReadOnlyModelViewSet):
    serializer_class = StockMovementSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def get_queryset(self):
        organization_id = self.request.headers.get("X-Organization-ID")
        membership = Membership.objects.filter(
            user=self.request.user, organization_id=organization_id,
            is_active=True, organization__is_active=True,
        ).select_related("organization").first()
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        return StockMovement.objects.filter(
            product__organization=membership.organization,
            location__in=accessible_locations(self.request.user, membership.organization),
        ).select_related("product", "location", "created_by")


class SaleViewSet(OrganizationScopedViewSet):
    http_method_names = ("get", "post", "head", "options")

    def get_queryset(self):
        return Sale.objects.filter(
            organization=self.get_organization(),
            location__in=self.get_accessible_locations(),
        ).prefetch_related("lines__product")

    def get_serializer_class(self):
        return SaleCreateSerializer if self.action == "create" else SaleReadSerializer

    def perform_create(self, serializer):
        membership = membership_for(self.request.user, self.get_organization())
        if membership.role not in {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER, Membership.Role.SALES}:
            raise PermissionDenied("Your role cannot create sales.")
        location = serializer.validated_data["location"]
        if not self.get_accessible_locations().filter(pk=location.pk).exists():
            raise PermissionDenied("You cannot create sales at this branch.")
        serializer.save()

    @action(detail=True, methods=("post",), url_path="complete")
    def complete(self, request, pk=None):
        sale = self.get_object()
        complete_sale(sale=sale, user=request.user)
        sale.refresh_from_db()
        return Response(SaleReadSerializer(sale).data)


class PurchaseOrderViewSet(OrganizationScopedViewSet):
    def get_queryset(self):
        return PurchaseOrder.objects.filter(
            organization=self.get_organization(),
            destination__in=self.get_accessible_locations(),
        ).select_related("supplier", "destination", "created_by", "approved_by").prefetch_related("lines__product")

    def get_serializer_class(self):
        return PurchaseOrderCreateSerializer if self.action == "create" else PurchaseOrderReadSerializer

    def perform_create(self, serializer):
        membership = membership_for(self.request.user, self.get_organization())
        if membership.role not in {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER, Membership.Role.STOREKEEPER}:
            raise PermissionDenied("Your role cannot create purchase orders.")
        destination = serializer.validated_data["destination"]
        if not self.get_accessible_locations().filter(pk=destination.pk).exists():
            raise PermissionDenied("You cannot create purchase orders for this branch.")
        order = serializer.save()
        from .models import AuditEvent
        AuditEvent.objects.create(
            organization=order.organization, actor=self.request.user,
            action="purchase_order.created", object_type="PurchaseOrder",
            object_id=str(order.pk), metadata={"reference": order.reference},
        )

    @action(detail=True, methods=("post",))
    def approve(self, request, pk=None):
        order = approve_purchase_order(purchase_order=self.get_object(), user=request.user)
        order.refresh_from_db()
        return Response(PurchaseOrderReadSerializer(order).data)

    @action(detail=True, methods=("post",))
    def receive(self, request, pk=None):
        order = self.get_object()
        serializer = ReceivePurchaseOrderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        receipt = receive_purchase_order(
            purchase_order=order,
            received_lines=serializer.validated_data["lines"],
            user=request.user,
            idempotency_key=serializer.validated_data["idempotency_key"],
        )
        return Response(PurchaseReceiptSerializer(receipt).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("post",))
    def cancel(self, request, pk=None):
        order = cancel_purchase_order(purchase_order=self.get_object(), user=request.user)
        order.refresh_from_db()
        return Response(PurchaseOrderReadSerializer(order).data)


class PurchaseReceiptViewSet(ReadOnlyModelViewSet):
    permission_classes = (permissions.IsAuthenticated,)
    serializer_class = PurchaseReceiptSerializer

    def get_queryset(self):
        organization_id = self.request.headers.get("X-Organization-ID")
        membership = membership_for(self.request.user, organization_id) if organization_id else None
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        locations = accessible_locations(self.request.user, membership.organization)
        return PurchaseReceipt.objects.filter(
            purchase_order__organization=membership.organization,
            purchase_order__destination__in=locations,
        ).prefetch_related("lines__purchase_order_line__product")


class StockTransferViewSet(OrganizationScopedViewSet):
    def get_queryset(self):
        locations = self.get_accessible_locations()
        return StockTransfer.objects.filter(
            organization=self.get_organization(),
        ).filter(Q(source__in=locations) | Q(destination__in=locations)).select_related(
            "source", "destination", "requested_by", "approved_by",
        ).prefetch_related("lines__product")

    def get_serializer_class(self):
        return StockTransferCreateSerializer if self.action == "create" else StockTransferReadSerializer

    def perform_create(self, serializer):
        membership = membership_for(self.request.user, self.get_organization())
        if membership.role not in {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER, Membership.Role.STOREKEEPER}:
            raise PermissionDenied("Your role cannot request transfers.")
        source = serializer.validated_data["source"]
        if not self.get_accessible_locations().filter(pk=source.pk).exists():
            raise PermissionDenied("You cannot request transfers from this branch.")
        transfer = serializer.save()
        from .models import AuditEvent
        AuditEvent.objects.create(
            organization=transfer.organization, actor=self.request.user,
            action="transfer.requested", object_type="StockTransfer",
            object_id=str(transfer.pk), metadata={"reference": transfer.reference},
        )

    @action(detail=True, methods=("post",))
    def approve(self, request, pk=None):
        transfer = approve_transfer(transfer=self.get_object(), user=request.user)
        transfer.refresh_from_db()
        return Response(StockTransferReadSerializer(transfer).data)

    @action(detail=True, methods=("post",))
    def reject(self, request, pk=None):
        reason = str(request.data.get("reason", "")).strip()
        transfer = reject_transfer(transfer=self.get_object(), user=request.user, reason=reason)
        transfer.refresh_from_db()
        return Response(StockTransferReadSerializer(transfer).data)

    @action(detail=True, methods=("post",))
    def cancel(self, request, pk=None):
        transfer = cancel_transfer(transfer=self.get_object(), user=request.user)
        transfer.refresh_from_db()
        return Response(StockTransferReadSerializer(transfer).data)

    @action(
        detail=True,
        methods=("post",),
        url_path="dispatch",
        url_name="dispatch",
    )
    def dispatch_transfer_action(self, request, pk=None):
        transfer = dispatch_transfer(
            transfer=self.get_object(),
            user=request.user,
        )
        transfer.refresh_from_db()
        return Response(StockTransferReadSerializer(transfer).data)

    @action(detail=True, methods=("post",))
    def receive(self, request, pk=None):
        transfer = self.get_object()
        serializer = TransferReceiptSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        lines = serializer.validated_data["lines"]
        transfer = receive_transfer(
            transfer=transfer,
            received_quantities={key: value["quantity"] for key, value in lines.items()},
            discrepancy_reasons={key: value["reason"] for key, value in lines.items()},
            user=request.user,
        )
        transfer.refresh_from_db()
        return Response(StockTransferReadSerializer(transfer).data)


class StockAdjustmentViewSet(OrganizationScopedViewSet):
    def get_queryset(self):
        return StockAdjustment.objects.filter(
            organization=self.get_organization(),
            location__in=self.get_accessible_locations(),
        ).select_related("location", "requested_by", "reviewed_by").prefetch_related("lines__product")

    def get_serializer_class(self):
        return StockAdjustmentCreateSerializer if self.action == "create" else StockAdjustmentReadSerializer

    def perform_create(self, serializer):
        membership = membership_for(self.request.user, self.get_organization())
        if membership.role not in {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER, Membership.Role.STOREKEEPER}:
            raise PermissionDenied("Your role cannot request stock adjustments.")
        location = serializer.validated_data["location"]
        if not self.get_accessible_locations().filter(pk=location.pk).exists():
            raise PermissionDenied("You cannot request adjustments for this branch.")
        adjustment = serializer.save()
        from .models import AuditEvent
        AuditEvent.objects.create(
            organization=adjustment.organization, actor=self.request.user,
            action="stock_adjustment.requested", object_type="StockAdjustment",
            object_id=str(adjustment.pk), metadata={"reference": adjustment.reference},
        )

    @action(detail=True, methods=("post",))
    def approve(self, request, pk=None):
        adjustment = review_stock_adjustment(
            adjustment=self.get_object(), user=request.user, approve=True,
            review_note=str(request.data.get("review_note", "")),
        )
        adjustment.refresh_from_db()
        return Response(StockAdjustmentReadSerializer(adjustment).data)

    @action(detail=True, methods=("post",))
    def reject(self, request, pk=None):
        adjustment = review_stock_adjustment(
            adjustment=self.get_object(), user=request.user, approve=False,
            review_note=str(request.data.get("review_note", "")),
        )
        adjustment.refresh_from_db()
        return Response(StockAdjustmentReadSerializer(adjustment).data)


class OpeningStockImportView(generics.ListCreateAPIView):
    permission_classes = (permissions.IsAuthenticated,)

    def get_queryset(self):
        organization_id = self.request.headers.get("X-Organization-ID")
        membership = membership_for(self.request.user, organization_id) if organization_id else None
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        return OpeningStockImport.objects.filter(
            organization=membership.organization,
            location__in=accessible_locations(self.request.user, membership.organization),
        ).prefetch_related("lines__product")

    def get_serializer_class(self):
        return OpeningStockImportSerializer if self.request.method == "POST" else OpeningStockImportReadSerializer

    def get_serializer_context(self):
        context = super().get_serializer_context()
        organization_id = self.request.headers.get("X-Organization-ID")
        membership = membership_for(self.request.user, organization_id) if organization_id else None
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        context["organization"] = membership.organization
        return context

    def create(self, request, *args, **kwargs):
        organization = self.get_serializer_context()["organization"]
        upload = request.FILES.get("file")
        if upload:
            location = Location.objects.filter(
                pk=request.data.get("location"), organization=organization,
            ).first()
            if not location:
                raise PermissionDenied("Select a valid branch in the active organization.")
            reference = str(request.data.get("reference", "")).strip()
            idempotency_key = str(request.data.get("idempotency_key", "")).strip()
            if not reference or not idempotency_key:
                from rest_framework.exceptions import ValidationError
                raise ValidationError("reference and idempotency_key are required.")
            if upload.size > 5 * 1024 * 1024:
                from rest_framework.exceptions import ValidationError
                raise ValidationError({"file": "CSV uploads are limited to 5 MB."})
            try:
                reader = csv.DictReader(upload.read().decode("utf-8-sig").splitlines())
                if not reader.fieldnames or not {"sku", "quantity"}.issubset(set(reader.fieldnames)):
                    raise ValueError("CSV must contain sku and quantity columns.")
                rows, seen = [], set()
                for line_number, item in enumerate(reader, start=2):
                    sku = (item.get("sku") or "").strip()
                    if not sku or sku in seen:
                        raise ValueError(f"Line {line_number}: missing or duplicate SKU.")
                    seen.add(sku)
                    product = Product.objects.filter(organization=organization, sku=sku).first()
                    if not product:
                        raise ValueError(f"Line {line_number}: unknown SKU {sku}.")
                    try:
                        quantity = Decimal(str(item.get("quantity", "")))
                    except InvalidOperation:
                        raise ValueError(f"Line {line_number}: invalid quantity for {sku}.")
                    rows.append({"product": product, "quantity": quantity})
            except (UnicodeDecodeError, csv.Error, ValueError) as exc:
                from rest_framework.exceptions import ValidationError
                raise ValidationError({"file": str(exc)})
        else:
            serializer = self.get_serializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            values = serializer.validated_data
            location, reference, idempotency_key, rows = (
                values["location"], values["reference"], values["idempotency_key"], values["rows"],
            )

        imported = import_opening_stock(
            organization=organization, location=location, reference=reference,
            idempotency_key=idempotency_key, rows=rows, user=request.user,
        )
        return Response(OpeningStockImportReadSerializer(imported).data, status=status.HTTP_201_CREATED)
