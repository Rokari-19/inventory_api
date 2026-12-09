from django.db.models import Q
from django.core.exceptions import ObjectDoesNotExist
from rest_framework.exceptions import PermissionDenied

from .models import Location, Membership


ROLE_GROUPS = {
    "manage_catalogue": {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER},
    "manage_locations": {Membership.Role.OWNER, Membership.Role.ADMIN},
    "manage_purchasing": {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER},
    "manage_transfers": {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER},
    "dispatch_stock": {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER, Membership.Role.STOREKEEPER},
    "create_adjustments": {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER, Membership.Role.STOREKEEPER},
    "manage_adjustments": {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER},
    "sell": {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER, Membership.Role.SALES},
    "void_sales": {Membership.Role.OWNER, Membership.Role.ADMIN, Membership.Role.MANAGER},
}


def membership_for(user, organization):
    return Membership.objects.filter(user=user, organization=organization, is_active=True).first()


def require_role(user, organization, capability):
    membership = membership_for(user, organization)
    if not membership or membership.role not in ROLE_GROUPS[capability]:
        raise PermissionDenied("Your organization role cannot perform this action.")
    return membership


def accessible_locations(user, organization):
    membership = membership_for(user, organization)
    if not membership:
        return Location.objects.none()
    if membership.role in {Membership.Role.OWNER, Membership.Role.ADMIN}:
        return organization.locations.filter(is_active=True)
    return membership.locations.filter(is_active=True)


def ensure_location_access(user, organization, location):
    if location.organization_id != organization.pk:
        raise PermissionDenied("Location does not belong to the active organization.")
    if not accessible_locations(user, organization).filter(pk=location.pk).exists():
        raise PermissionDenied("You do not have access to this location.")
