from rest_framework import serializers

from .models import (
    Category, Location, Organization, Product, Sale, SaleLine, StockBalance,
    StockMovement, Supplier, UnitOfMeasure, Membership,
)


class LocationSerializer(serializers.ModelSerializer):
    class Meta:
        model = Location
        fields = ("id", "name", "code", "address", "is_active")


class CategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = Category
        fields = ("id", "name", "is_active")


class UnitOfMeasureSerializer(serializers.ModelSerializer):
    class Meta:
        model = UnitOfMeasure
        fields = ("id", "name", "symbol")


class ProductSerializer(serializers.ModelSerializer):
    class Meta:
        model = Product
        fields = ("id", "sku", "name", "description", "category", "unit", "reorder_level", "is_active", "created_at")
        read_only_fields = ("id", "created_at")

    def validate(self, attrs):
        organization = self.context["organization"]
        for field in ("category", "unit"):
            value = attrs.get(field, getattr(self.instance, field, None))
            if value and value.organization_id != organization.id:
                raise serializers.ValidationError({field: "Must belong to the active organization."})
        return attrs


class SupplierSerializer(serializers.ModelSerializer):
    class Meta:
        model = Supplier
        fields = ("id", "name", "email", "phone", "address", "is_active")


class StockBalanceSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)
    location_name = serializers.CharField(source="location.name", read_only=True)

    class Meta:
        model = StockBalance
        fields = ("id", "product", "product_name", "sku", "location", "location_name", "quantity", "updated_at")


class StockMovementSerializer(serializers.ModelSerializer):
    class Meta:
        model = StockMovement
        fields = ("id", "product", "location", "movement_type", "quantity_delta", "balance_after", "reference", "reason", "created_by", "created_at")
        read_only_fields = fields


class SaleLineInputSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    quantity = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0.001)
    unit_price = serializers.DecimalField(max_digits=16, decimal_places=2, min_value=0)


class SaleCreateSerializer(serializers.ModelSerializer):
    lines = SaleLineInputSerializer(many=True, allow_empty=False)

    class Meta:
        model = Sale
        fields = ("id", "location", "reference", "lines", "status", "created_at")
        read_only_fields = ("id", "status", "created_at")

    def validate(self, attrs):
        organization = self.context["organization"]
        if attrs["location"].organization_id != organization.id:
            raise serializers.ValidationError({"location": "Must belong to the active organization."})
        seen = set()
        for line in attrs["lines"]:
            product = line["product"]
            if product.organization_id != organization.id:
                raise serializers.ValidationError("All products must belong to the active organization.")
            if product.pk in seen:
                raise serializers.ValidationError("A product may appear only once per sale.")
            seen.add(product.pk)
        return attrs

    def create(self, validated_data):
        lines = validated_data.pop("lines")
        sale = Sale.objects.create(organization=self.context["organization"], created_by=self.context["request"].user, **validated_data)
        SaleLine.objects.bulk_create([SaleLine(sale=sale, **line) for line in lines])
        return sale

class OrganizationMembershipSerializer(serializers.ModelSerializer):
    organization_id = serializers.IntegerField(
        source="organization.id",
        read_only=True
    )
    organization_name = serializers.CharField(
        source="organization.name",
        read_only=True
    )
    organization_slug = serializers.CharField(
        source="organization.slug",
        read_only=True
    )
    locations = serializers.SerializerMethodField()

    class Meta:
        model = Membership
        fields = (
            "organization_id",
            "organization_name",
            "organization_slug",
            "role",
            "locations",
        )

    def get_locations(self, obj):
        if obj.role in {
            Membership.Role.OWNER,
            Membership.Role.ADMIN,
        }:
            locations = obj.organization.locations.filter(
                is_active=True
            )
        else:
            locations = obj.locations.filter(is_active=True)

        return LocationSerializer(locations, many=True).data