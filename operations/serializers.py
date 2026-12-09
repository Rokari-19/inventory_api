from rest_framework import serializers

from .models import (
    Category, Location, Membership, OpeningStockImport, OpeningStockImportLine,
    Product, PurchaseOrder, PurchaseOrderLine, PurchaseReceipt, PurchaseReceiptLine,
    Sale, SaleLine, StockAdjustment, StockAdjustmentLine, StockBalance,
    StockMovement, StockTransfer, StockTransferLine, Supplier, UnitOfMeasure,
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
        sku = attrs.get("sku", getattr(self.instance, "sku", None))
        qs = Product.objects.filter(organization=organization, sku=sku)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if sku and qs.exists():
            raise serializers.ValidationError({"sku": "SKU already exists in this organization."})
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


class SaleLineSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)

    class Meta:
        model = SaleLine
        fields = ("id", "product", "product_name", "sku", "quantity", "unit_price")


class SaleReadSerializer(serializers.ModelSerializer):
    lines = SaleLineSerializer(many=True, read_only=True)

    class Meta:
        model = Sale
        fields = ("id", "location", "reference", "status", "created_by", "completed_at", "created_at", "lines")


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
            if product.organization_id != organization.id or product.pk in seen:
                raise serializers.ValidationError("Sale lines must use unique products in the active organization.")
            seen.add(product.pk)
        return attrs

    def create(self, validated_data):
        from django.db import transaction
        lines = validated_data.pop("lines")
        with transaction.atomic():
            sale = Sale.objects.create(
                organization=self.context["organization"],
                created_by=self.context["request"].user, **validated_data,
            )
            SaleLine.objects.bulk_create([SaleLine(sale=sale, **line) for line in lines])
        return sale


class OrganizationMembershipSerializer(serializers.ModelSerializer):
    organization_id = serializers.IntegerField(source="organization.id", read_only=True)
    organization_name = serializers.CharField(source="organization.name", read_only=True)
    organization_slug = serializers.CharField(source="organization.slug", read_only=True)
    locations = serializers.SerializerMethodField()

    class Meta:
        model = Membership
        fields = ("organization_id", "organization_name", "organization_slug", "role", "locations")

    def get_locations(self, obj):
        if obj.role in {Membership.Role.OWNER, Membership.Role.ADMIN}:
            locations = obj.organization.locations.filter(is_active=True)
        else:
            locations = obj.locations.filter(is_active=True)
        return LocationSerializer(locations, many=True).data


class PurchaseOrderLineInputSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    ordered_quantity = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0.001)
    unit_cost = serializers.DecimalField(max_digits=16, decimal_places=2, min_value=0)


class PurchaseOrderLineSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)
    outstanding_quantity = serializers.SerializerMethodField()

    class Meta:
        model = PurchaseOrderLine
        fields = ("id", "product", "product_name", "sku", "ordered_quantity", "received_quantity", "outstanding_quantity", "unit_cost")

    def get_outstanding_quantity(self, obj):
        return obj.ordered_quantity - obj.received_quantity


class PurchaseOrderReadSerializer(serializers.ModelSerializer):
    lines = PurchaseOrderLineSerializer(many=True, read_only=True)
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    destination_name = serializers.CharField(source="destination.name", read_only=True)

    class Meta:
        model = PurchaseOrder
        fields = ("id", "reference", "supplier", "supplier_name", "destination", "destination_name",
                  "status", "created_by", "approved_by", "created_at", "updated_at", "lines")


class PurchaseOrderCreateSerializer(serializers.ModelSerializer):
    lines = PurchaseOrderLineInputSerializer(many=True, allow_empty=False)

    class Meta:
        model = PurchaseOrder
        fields = ("id", "reference", "supplier", "destination", "lines", "status", "created_at")
        read_only_fields = ("id", "status", "created_at")

    def validate(self, attrs):
        organization = self.context["organization"]
        if attrs["supplier"].organization_id != organization.id or attrs["destination"].organization_id != organization.id:
            raise serializers.ValidationError("Supplier and destination must belong to the active organization.")
        if PurchaseOrder.objects.filter(organization=organization, reference=attrs["reference"]).exists():
            raise serializers.ValidationError({"reference": "Reference already exists."})
        seen = set()
        for line in attrs["lines"]:
            product = line["product"]
            if product.organization_id != organization.id or product.pk in seen:
                raise serializers.ValidationError("Purchase-order lines must use unique products in this organization.")
            seen.add(product.pk)
        return attrs

    def create(self, validated_data):
        from django.db import transaction
        lines = validated_data.pop("lines")
        with transaction.atomic():
            order = PurchaseOrder.objects.create(
                organization=self.context["organization"],
                created_by=self.context["request"].user, **validated_data,
            )
            PurchaseOrderLine.objects.bulk_create([
                PurchaseOrderLine(purchase_order=order, **line) for line in lines
            ])
        return order


class ReceiptLineSerializer(serializers.ModelSerializer):
    product = serializers.IntegerField(source="purchase_order_line.product_id", read_only=True)
    product_name = serializers.CharField(source="purchase_order_line.product.name", read_only=True)

    class Meta:
        model = PurchaseReceiptLine
        fields = ("id", "purchase_order_line", "product", "product_name", "quantity", "unit_cost")


class PurchaseReceiptSerializer(serializers.ModelSerializer):
    lines = ReceiptLineSerializer(many=True, read_only=True)

    class Meta:
        model = PurchaseReceipt
        fields = ("id", "purchase_order", "idempotency_key", "received_by", "received_at", "lines")


class ReceivePurchaseOrderSerializer(serializers.Serializer):
    idempotency_key = serializers.CharField(max_length=100)
    lines = serializers.ListField(child=serializers.DictField(), allow_empty=False)

    def validate_lines(self, value):
        normalized = {}
        for item in value:
            if set(item) != {"purchase_order_line", "quantity"}:
                raise serializers.ValidationError("Each line requires purchase_order_line and quantity.")
            try:
                line_id = serializers.IntegerField(min_value=1).run_validation(item["purchase_order_line"])
            except serializers.ValidationError as exc:
                raise serializers.ValidationError({"purchase_order_line": exc.detail})
            key = str(line_id)
            if key in normalized:
                raise serializers.ValidationError("A purchase-order line may only appear once per receipt.")
            try:
                quantity = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0.001).run_validation(item["quantity"])
                normalized[key] = quantity
            except serializers.ValidationError as exc:
                raise serializers.ValidationError({key: exc.detail})
        return normalized


class TransferLineInputSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    quantity = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0.001)


class TransferLineSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)

    class Meta:
        model = StockTransferLine
        fields = ("id", "product", "product_name", "sku", "quantity", "received_quantity", "discrepancy_reason")


class StockTransferReadSerializer(serializers.ModelSerializer):
    lines = TransferLineSerializer(many=True, read_only=True)
    source_name = serializers.CharField(source="source.name", read_only=True)
    destination_name = serializers.CharField(source="destination.name", read_only=True)

    class Meta:
        model = StockTransfer
        fields = ("id", "reference", "source", "source_name", "destination", "destination_name",
                  "status", "requested_by", "approved_by", "dispatched_at", "received_at", "created_at", "lines")


class StockTransferCreateSerializer(serializers.ModelSerializer):
    lines = TransferLineInputSerializer(many=True, allow_empty=False)

    class Meta:
        model = StockTransfer
        fields = ("id", "reference", "source", "destination", "lines", "status", "created_at")
        read_only_fields = ("id", "status", "created_at")

    def validate(self, attrs):
        org = self.context["organization"]
        if attrs["source"].organization_id != org.id or attrs["destination"].organization_id != org.id:
            raise serializers.ValidationError("Both branches must belong to the active organization.")
        if attrs["source"].pk == attrs["destination"].pk:
            raise serializers.ValidationError("Source and destination branches must differ.")
        if StockTransfer.objects.filter(organization=org, reference=attrs["reference"]).exists():
            raise serializers.ValidationError({"reference": "Reference already exists."})
        seen = set()
        for line in attrs["lines"]:
            product = line["product"]
            if product.organization_id != org.id or product.pk in seen:
                raise serializers.ValidationError("Transfer lines must use unique products in this organization.")
            seen.add(product.pk)
        return attrs

    def create(self, validated_data):
        from django.db import transaction
        lines = validated_data.pop("lines")
        with transaction.atomic():
            transfer = StockTransfer.objects.create(
                organization=self.context["organization"],
                requested_by=self.context["request"].user, **validated_data,
            )
            StockTransferLine.objects.bulk_create([
                StockTransferLine(transfer=transfer, **line) for line in lines
            ])
        return transfer


class TransferReceiptSerializer(serializers.Serializer):
    lines = serializers.ListField(child=serializers.DictField(), allow_empty=False)

    def validate_lines(self, value):
        normalized = {}
        for item in value:
            if not {"transfer_line", "received_quantity"}.issubset(item) or set(item) - {"transfer_line", "received_quantity", "discrepancy_reason"}:
                raise serializers.ValidationError("Each line requires transfer_line, received_quantity and optional discrepancy_reason.")
            try:
                line_id = serializers.IntegerField(min_value=1).run_validation(item["transfer_line"])
            except serializers.ValidationError as exc:
                raise serializers.ValidationError({"transfer_line": exc.detail})
            key = str(line_id)
            if key in normalized:
                raise serializers.ValidationError("A transfer line may only appear once.")
            qty = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0).run_validation(item["received_quantity"])
            normalized[key] = {"quantity": qty, "reason": item.get("discrepancy_reason", "")}
        return normalized


class AdjustmentLineInputSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    quantity_delta = serializers.DecimalField(max_digits=16, decimal_places=3)


class AdjustmentLineSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)

    class Meta:
        model = StockAdjustmentLine
        fields = ("id", "product", "product_name", "sku", "quantity_delta")


class StockAdjustmentReadSerializer(serializers.ModelSerializer):
    lines = AdjustmentLineSerializer(many=True, read_only=True)

    class Meta:
        model = StockAdjustment
        fields = ("id", "reference", "location", "reason", "status", "requested_by",
                  "reviewed_by", "reviewed_at", "review_note", "created_at", "lines")


class StockAdjustmentCreateSerializer(serializers.ModelSerializer):
    lines = AdjustmentLineInputSerializer(many=True, allow_empty=False)

    class Meta:
        model = StockAdjustment
        fields = ("id", "reference", "location", "reason", "lines", "status", "created_at")
        read_only_fields = ("id", "status", "created_at")

    def validate(self, attrs):
        org = self.context["organization"]
        if attrs["location"].organization_id != org.id:
            raise serializers.ValidationError({"location": "Must belong to the active organization."})
        if StockAdjustment.objects.filter(organization=org, reference=attrs["reference"]).exists():
            raise serializers.ValidationError({"reference": "Reference already exists."})
        seen = set()
        for line in attrs["lines"]:
            product = line["product"]
            if product.organization_id != org.id or product.pk in seen or line["quantity_delta"] == 0:
                raise serializers.ValidationError("Adjustment lines need unique organization products and non-zero deltas.")
            seen.add(product.pk)
        return attrs

    def create(self, validated_data):
        from django.db import transaction
        lines = validated_data.pop("lines")
        with transaction.atomic():
            adjustment = StockAdjustment.objects.create(
                organization=self.context["organization"],
                requested_by=self.context["request"].user, **validated_data,
            )
            StockAdjustmentLine.objects.bulk_create([
                StockAdjustmentLine(adjustment=adjustment, **line) for line in lines
            ])
        return adjustment


class OpeningStockImportSerializer(serializers.Serializer):
    location = serializers.PrimaryKeyRelatedField(queryset=Location.objects.all())
    reference = serializers.CharField(max_length=64)
    idempotency_key = serializers.CharField(max_length=100)
    rows = serializers.ListField(child=serializers.DictField(), allow_empty=False)

    def validate_rows(self, value):
        result, seen = [], set()
        for item in value:
            if set(item) != {"product", "quantity"}:
                raise serializers.ValidationError("Each row requires product and quantity.")
            product = Product.objects.filter(pk=item["product"]).first()
            if not product:
                raise serializers.ValidationError(f"Unknown product: {item['product']}.")
            if product.pk in seen:
                raise serializers.ValidationError(f"Duplicate product: {product.pk}.")
            seen.add(product.pk)
            quantity = serializers.DecimalField(max_digits=16, decimal_places=3, min_value=0.001).run_validation(item["quantity"])
            result.append({"product": product, "quantity": quantity})
        return result


class OpeningStockImportReadSerializer(serializers.ModelSerializer):
    lines = serializers.SerializerMethodField()

    class Meta:
        model = OpeningStockImport
        fields = ("id", "location", "reference", "idempotency_key", "imported_by", "created_at", "lines")

    def get_lines(self, obj):
        return [{"product": line.product_id, "sku": line.product.sku,
                 "name": line.product.name, "quantity": str(line.quantity)}
                for line in obj.lines.select_related("product")]
