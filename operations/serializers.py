from django.db import transaction
from rest_framework import serializers

from .models import (
    Category, Location, Organization, Product, Sale, SaleLine, StockBalance,
    StockMovement, Supplier, UnitOfMeasure, Membership,
)
from .permissions import accessible_locations


class OrganizationMembershipSerializer(serializers.ModelSerializer):
    organization_id = serializers.IntegerField(source="organization.id", read_only=True)
    organization_name = serializers.CharField(source="organization.name", read_only=True)
    organization_slug = serializers.CharField(source="organization.slug", read_only=True)
    locations = serializers.SerializerMethodField()

    class Meta:
        model = Membership
        fields = ("organization_id", "organization_name", "organization_slug", "role", "locations")

    def get_locations(self, obj):
        return LocationSerializer(accessible_locations(obj.user, obj.organization), many=True).data


class LocationSerializer(serializers.ModelSerializer):
    class Meta:
        model = Location
        fields = ("id", "name", "code", "address", "is_active")
        read_only_fields = ("id",)


class CategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = Category
        fields = ("id", "name", "is_active")
        read_only_fields = ("id",)

    def validate_name(self, value):
        queryset = Category.objects.filter(organization=self.context["organization"], name=value)
        if self.instance:
            queryset = queryset.exclude(pk=self.instance.pk)
        if queryset.exists():
            raise serializers.ValidationError("A category with this name already exists.")
        return value


class UnitOfMeasureSerializer(serializers.ModelSerializer):
    class Meta:
        model = UnitOfMeasure
        fields = ("id", "name", "symbol")
        read_only_fields = ("id",)

    def validate_symbol(self, value):
        queryset = UnitOfMeasure.objects.filter(organization=self.context["organization"], symbol=value)
        if self.instance:
            queryset = queryset.exclude(pk=self.instance.pk)
        if queryset.exists():
            raise serializers.ValidationError("A unit with this symbol already exists.")
        return value


class ProductSerializer(serializers.ModelSerializer):
    category_name = serializers.CharField(source="category.name", read_only=True)
    unit_name = serializers.CharField(source="unit.name", read_only=True)
    unit_symbol = serializers.CharField(source="unit.symbol", read_only=True)

    class Meta:
        model = Product
        fields = ("id", "sku", "name", "description", "category", "category_name",
                  "unit", "unit_name", "unit_symbol", "reorder_level", "is_active", "created_at")
        read_only_fields = ("id", "created_at", "category_name", "unit_name", "unit_symbol")

    def validate(self, attrs):
        organization = self.context["organization"]
        sku = attrs.get("sku", getattr(self.instance, "sku", None))
        if sku:
            queryset = Product.objects.filter(organization=organization, sku=sku)
            if self.instance:
                queryset = queryset.exclude(pk=self.instance.pk)
            if queryset.exists():
                raise serializers.ValidationError({"sku": "A product with this SKU already exists."})
        for field in ("category", "unit"):
            value = attrs.get(field, getattr(self.instance, field, None))
            if value and value.organization_id != organization.id:
                raise serializers.ValidationError({field: "Must belong to the active organization."})
        return attrs


class SupplierSerializer(serializers.ModelSerializer):
    class Meta:
        model = Supplier
        fields = ("id", "name", "email", "phone", "address", "is_active")
        read_only_fields = ("id",)

    def validate_name(self, value):
        queryset = Supplier.objects.filter(organization=self.context["organization"], name=value)
        if self.instance:
            queryset = queryset.exclude(pk=self.instance.pk)
        if queryset.exists():
            raise serializers.ValidationError("A supplier with this name already exists.")
        return value


class StockBalanceSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)
    unit_symbol = serializers.CharField(source="product.unit.symbol", read_only=True)
    reorder_level = serializers.DecimalField(source="product.reorder_level", max_digits=16, decimal_places=3, read_only=True)
    location_name = serializers.CharField(source="location.name", read_only=True)
    is_low_stock = serializers.SerializerMethodField()

    class Meta:
        model = StockBalance
        fields = ("id", "product", "product_name", "sku", "unit_symbol", "reorder_level",
                  "location", "location_name", "quantity", "is_low_stock", "updated_at")

    def get_is_low_stock(self, obj):
        return obj.quantity <= obj.product.reorder_level


class StockMovementSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)
    location_name = serializers.CharField(source="location.name", read_only=True)
    actor_name = serializers.CharField(source="created_by.username", read_only=True)

    class Meta:
        model = StockMovement
        fields = ("id", "product", "product_name", "sku", "location", "location_name",
                  "movement_type", "quantity_delta", "balance_after", "reference",
                  "reason", "created_by", "actor_name", "created_at")
        read_only_fields = fields


class SaleLineInputSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    quantity = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0.001)
    unit_price = serializers.DecimalField(max_digits=16, decimal_places=2, min_value=0)


class SaleLineSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)
    unit_symbol = serializers.CharField(source="product.unit.symbol", read_only=True)

    class Meta:
        model = SaleLine
        fields = ("id", "product", "product_name", "sku", "unit_symbol", "quantity", "unit_price")


class SaleCreateSerializer(serializers.ModelSerializer):
    lines = SaleLineInputSerializer(many=True, allow_empty=False)

    class Meta:
        model = Sale
        fields = ("id", "location", "reference", "lines", "status", "created_at")
        read_only_fields = ("id", "status", "created_at")

    def validate(self, attrs):
        organization = self.context["organization"]
        queryset = Sale.objects.filter(organization=organization, reference=attrs["reference"])
        if self.instance:
            queryset = queryset.exclude(pk=self.instance.pk)
        if queryset.exists():
            raise serializers.ValidationError({"reference": "A sale with this reference already exists."})
        location = attrs["location"]
        if location.organization_id != organization.id:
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

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        sale = Sale.objects.create(
            organization=self.context["organization"],
            created_by=self.context["request"].user,
            **validated_data,
        )
        SaleLine.objects.bulk_create([SaleLine(sale=sale, **line) for line in lines])
        return sale


class SaleSerializer(serializers.ModelSerializer):
    location_name = serializers.CharField(source="location.name", read_only=True)
    lines = SaleLineSerializer(many=True, read_only=True)
    created_by_name = serializers.CharField(source="created_by.username", read_only=True)
    total = serializers.SerializerMethodField()

    class Meta:
        model = Sale
        fields = ("id", "location", "location_name", "reference", "status", "created_by_name",
                  "created_at", "completed_at", "lines", "total")

    def get_total(self, obj):
        return sum((line.quantity * line.unit_price for line in obj.lines.all()), 0)


class PurchaseOrderLineInputSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    ordered_quantity = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0.001)
    unit_cost = serializers.DecimalField(max_digits=16, decimal_places=2, min_value=0)


class PurchaseOrderLineSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)
    unit_symbol = serializers.CharField(source="product.unit.symbol", read_only=True)
    outstanding_quantity = serializers.SerializerMethodField()

    class Meta:
        model = PurchaseOrderLine
        fields = ("id", "product", "product_name", "sku", "unit_symbol", "ordered_quantity",
                  "received_quantity", "outstanding_quantity", "unit_cost")

    def get_outstanding_quantity(self, obj):
        return obj.ordered_quantity - obj.received_quantity


class PurchaseOrderCreateSerializer(serializers.ModelSerializer):
    lines = PurchaseOrderLineInputSerializer(many=True, allow_empty=False)

    class Meta:
        model = PurchaseOrder
        fields = ("id", "supplier", "destination", "reference", "lines", "status", "created_at")
        read_only_fields = ("id", "status", "created_at")

    def validate(self, attrs):
        organization = self.context["organization"]
        if PurchaseOrder.objects.filter(organization=organization, reference=attrs["reference"]).exists():
            raise serializers.ValidationError({"reference": "A purchase order with this reference already exists."})
        if attrs["supplier"].organization_id != organization.id:
            raise serializers.ValidationError({"supplier": "Supplier must belong to the active organization."})
        if attrs["destination"].organization_id != organization.id:
            raise serializers.ValidationError({"destination": "Location must belong to the active organization."})
        seen = set()
        for line in attrs["lines"]:
            product = line["product"]
            if product.organization_id != organization.id:
                raise serializers.ValidationError("All products must belong to the active organization.")
            if product.pk in seen:
                raise serializers.ValidationError("A product may appear only once per purchase order.")
            seen.add(product.pk)
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        order = PurchaseOrder.objects.create(
            organization=self.context["organization"],
            created_by=self.context["request"].user,
            **validated_data,
        )
        PurchaseOrderLine.objects.bulk_create([PurchaseOrderLine(purchase_order=order, **line) for line in lines])
        return order


class PurchaseOrderSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    destination_name = serializers.CharField(source="destination.name", read_only=True)
    lines = PurchaseOrderLineSerializer(many=True, read_only=True)
    created_by_name = serializers.CharField(source="created_by.username", read_only=True)

    class Meta:
        model = PurchaseOrder
        fields = ("id", "supplier", "supplier_name", "destination", "destination_name",
                  "reference", "status", "created_by_name", "created_at", "updated_at", "lines")


class PurchaseReceiptLineInputSerializer(serializers.Serializer):
    line = serializers.IntegerField(min_value=1)
    quantity = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0.001)


class PurchaseReceiptInputSerializer(serializers.Serializer):
    idempotency_key = serializers.CharField(max_length=150)
    lines = PurchaseReceiptLineInputSerializer(many=True, allow_empty=False)


class TransferLineInputSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    quantity = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0.001)


class TransferLineSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)
    in_transit_quantity = serializers.SerializerMethodField()
    discrepancy_quantity = serializers.SerializerMethodField()

    class Meta:
        model = StockTransferLine
        fields = ("id", "product", "product_name", "sku", "quantity", "received_quantity",
                  "in_transit_quantity", "discrepancy_quantity", "discrepancy_reason")

    def get_in_transit_quantity(self, obj):
        return obj.quantity if obj.received_quantity is None else 0

    def get_discrepancy_quantity(self, obj):
        if obj.received_quantity is None:
            return 0
        return max(obj.quantity - obj.received_quantity, 0)


class TransferCreateSerializer(serializers.ModelSerializer):
    lines = TransferLineInputSerializer(many=True, allow_empty=False)

    class Meta:
        model = StockTransfer
        fields = ("id", "reference", "source", "destination", "lines", "status", "created_at")
        read_only_fields = ("id", "status", "created_at")

    def validate(self, attrs):
        organization = self.context["organization"]
        if StockTransfer.objects.filter(organization=organization, reference=attrs["reference"]).exists():
            raise serializers.ValidationError({"reference": "A transfer with this reference already exists."})
        if attrs["source"].organization_id != organization.id or attrs["destination"].organization_id != organization.id:
            raise serializers.ValidationError("Both locations must belong to the active organization.")
        if attrs["source"].pk == attrs["destination"].pk:
            raise serializers.ValidationError({"destination": "Source and destination must be different."})
        seen = set()
        for line in attrs["lines"]:
            product = line["product"]
            if product.organization_id != organization.id:
                raise serializers.ValidationError("All products must belong to the active organization.")
            if product.pk in seen:
                raise serializers.ValidationError("A product may appear only once per transfer.")
            seen.add(product.pk)
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        transfer = StockTransfer.objects.create(
            organization=self.context["organization"],
            requested_by=self.context["request"].user,
            **validated_data,
        )
        StockTransferLine.objects.bulk_create([StockTransferLine(transfer=transfer, **line) for line in lines])
        return transfer


class StockTransferSerializer(serializers.ModelSerializer):
    source_name = serializers.CharField(source="source.name", read_only=True)
    destination_name = serializers.CharField(source="destination.name", read_only=True)
    requested_by_name = serializers.CharField(source="requested_by.username", read_only=True)
    lines = TransferLineSerializer(many=True, read_only=True)

    class Meta:
        model = StockTransfer
        fields = ("id", "reference", "source", "source_name", "destination", "destination_name",
                  "status", "requested_by_name", "approved_by", "dispatched_at", "received_at",
                  "created_at", "lines")


class TransferReceiveLineInputSerializer(serializers.Serializer):
    line = serializers.IntegerField(min_value=1)
    received_quantity = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0)
    discrepancy_reason = serializers.CharField(required=False, allow_blank=True)


class TransferReceiveInputSerializer(serializers.Serializer):
    lines = TransferReceiveLineInputSerializer(many=True, allow_empty=False)


class AdjustmentLineInputSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    quantity_delta = serializers.DecimalField(max_digits=16, decimal_places=3)


class AdjustmentCreateSerializer(serializers.ModelSerializer):
    lines = AdjustmentLineInputSerializer(many=True, allow_empty=False)

    class Meta:
        model = StockAdjustment
        fields = ("id", "location", "reference", "reason", "lines", "status", "created_at")
        read_only_fields = ("id", "status", "created_at")

    def validate(self, attrs):
        organization = self.context["organization"]
        if StockAdjustment.objects.filter(organization=organization, reference=attrs["reference"]).exists():
            raise serializers.ValidationError({"reference": "An adjustment with this reference already exists."})
        if attrs["location"].organization_id != organization.id:
            raise serializers.ValidationError({"location": "Location must belong to the active organization."})
        seen = set()
        for line in attrs["lines"]:
            product = line["product"]
            if product.organization_id != organization.id:
                raise serializers.ValidationError("All products must belong to the active organization.")
            if line["quantity_delta"] == 0:
                raise serializers.ValidationError("Adjustment quantities cannot be zero.")
            if product.pk in seen:
                raise serializers.ValidationError("A product may appear only once per adjustment.")
            seen.add(product.pk)
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        adjustment = StockAdjustment.objects.create(
            organization=self.context["organization"],
            created_by=self.context["request"].user,
            **validated_data,
        )
        StockAdjustmentLine.objects.bulk_create([StockAdjustmentLine(adjustment=adjustment, **line) for line in lines])
        return adjustment


class StockAdjustmentSerializer(serializers.ModelSerializer):
    location_name = serializers.CharField(source="location.name", read_only=True)
    created_by_name = serializers.CharField(source="created_by.username", read_only=True)
    reviewed_by_name = serializers.CharField(source="reviewed_by.username", read_only=True)
    lines = serializers.SerializerMethodField()

    class Meta:
        model = StockAdjustment
        fields = ("id", "location", "location_name", "reference", "reason", "status",
                  "created_by_name", "reviewed_by_name", "created_at", "lines")

    def get_lines(self, obj):
        return [{
            "id": line.pk,
            "product": line.product_id,
            "product_name": line.product.name,
            "sku": line.product.sku,
            "quantity_delta": str(line.quantity_delta),
        } for line in obj.lines.select_related("product")]


class StockAdjustmentCreateSerializer(AdjustmentCreateSerializer):
    pass


class AuditEventSerializer(serializers.ModelSerializer):
    actor_name = serializers.CharField(source="actor.username", read_only=True)

    class Meta:
        model = AuditEvent
        fields = ("id", "actor_name", "action", "object_type", "object_id", "metadata", "created_at")


class OpeningBalanceSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    location = serializers.PrimaryKeyRelatedField(queryset=Location.objects.all())
    quantity = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0.001)
    idempotency_key = serializers.CharField(max_length=150)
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
