from django.contrib import admin
from django.urls import include, path
from rest_framework import permissions

from drf_yasg import openapi
from drf_yasg.views import get_schema_view

schema_view = get_schema_view(
    openapi.Info(
        title="Inventory Operations API",
        default_version="v2",
        description=(
            "Organization-scoped inventory, purchasing, sales, transfer, "
            "adjustment and audit endpoints."
        ),
    ),
    public=True,
    permission_classes=(permissions.AllowAny,),
)

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/v1/", include("djoser.urls")),
    path("api/v1/", include("djoser.urls.authtoken")),
    # The legacy core API is intentionally not mounted: it is not organization-scoped.
    path("api/v2/operations/", include("operations.urls")),
    path("api/v2/swagger/", schema_view.with_ui("swagger", cache_timeout=0), name="schema-swagger-ui"),
    path("api/v2/redoc/", schema_view.with_ui("redoc", cache_timeout=0), name="schema-redoc"),
]
