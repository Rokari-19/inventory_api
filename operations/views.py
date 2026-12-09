from django.db.models import Sum
from rest_framework import generics, permissions, status
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from rest_framework.viewsets import ModelViewSet, ReadOnlyModelViewSet

from .models import (
    Category, Location, Membership, Product, Sale, StockBalance, StockMovement, Supplier, UnitOfMeasure,
)
from .permissions import accessible_locations, membership_for
from .serializers import (
    CategorySerializer, LocationSerializer, ProductSerializer, SaleCreateSerializer,
    StockBalanceSerializer, StockMovementSerializer, SupplierSerializer, UnitOfMeasureSerializer, OrganizationMembershipSerializer
)
from .services import complete_sale


class OrganizationScopedViewSet(ModelViewSet):
    permission_classes = (permissions.IsAuthenticated,)
    organization_lookup = None

    def get_organization(self):
        organization_id = self.request.headers.get("X-Organization-ID")
        if not organization_id:
            raise PermissionDenied("X-Organization-ID is required.")
        membership = Membership.objects.filter(
            user=self.request.user, organization_id=organization_id, is_active=True
        ).select_related("organization").first()
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        return membership.organization

    def get_serializer_context(self):
        context = super().get_serializer_context()
        context["organization"] = self.get_organization()
        return context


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

class SupplierViewSet(OrganizationScopedViewSet):
    serializer_class = SupplierSerializer

    def get_queryset(self):
        return Supplier.objects.filter(organization=self.get_organization())

    def perform_create(self, serializer):
        serializer.save(organization=self.get_organization())


class LocationListView(generics.ListAPIView):
    serializer_class = LocationSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def get_queryset(self):
        organization_id = self.request.headers.get("X-Organization-ID")
        membership = Membership.objects.filter(
            user=self.request.user, organization_id=organization_id, is_active=True
        ).select_related("organization").first()
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        if membership.role in {Membership.Role.OWNER, Membership.Role.ADMIN}:
            return membership.organization.locations.filter(is_active=True)
        return membership.locations.filter(is_active=True)


class StockBalanceViewSet(ReadOnlyModelViewSet):
    serializer_class = StockBalanceSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def get_queryset(self):
        organization_id = self.request.headers.get("X-Organization-ID")
        membership = Membership.objects.filter(
            user=self.request.user, organization_id=organization_id, is_active=True
        ).select_related("organization").first()
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        locations = accessible_locations(self.request.user, membership.organization)
        return StockBalance.objects.filter(
            product__organization=membership.organization, location__in=locations
        ).select_related("product", "location")


class StockMovementViewSet(ReadOnlyModelViewSet):
    serializer_class = StockMovementSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def get_queryset(self):
        organization_id = self.request.headers.get("X-Organization-ID")
        membership = Membership.objects.filter(
            user=self.request.user, organization_id=organization_id, is_active=True
        ).select_related("organization").first()
        if not membership:
            raise PermissionDenied("You do not have access to this organization.")
        locations = accessible_locations(self.request.user, membership.organization)
        return StockMovement.objects.filter(
            product__organization=membership.organization, location__in=locations
        ).select_related("product", "location", "created_by")


class SaleViewSet(OrganizationScopedViewSet):
    http_method_names = ("get", "post", "head", "options")

    def get_queryset(self):
        organization = self.get_organization()
        locations = accessible_locations(self.request.user, organization)
        return Sale.objects.filter(organization=organization, location__in=locations).prefetch_related("lines")

    def get_serializer_class(self):
        return SaleCreateSerializer

    def perform_create(self, serializer):
        location = serializer.validated_data["location"]
        if location not in accessible_locations(self.request.user, self.get_organization()):
            raise PermissionDenied("You cannot create sales at this location.")
        serializer.save()

    @action(detail=True, methods=("post",), url_path="complete")
    def complete(self, request, pk=None):
        sale = self.get_object()
        if not membership_for(request.user, sale.organization):
            raise PermissionDenied()
        complete_sale(sale=sale, user=request.user)
        return Response({"status": sale.Status.COMPLETED}, status=status.HTTP_200_OK)
