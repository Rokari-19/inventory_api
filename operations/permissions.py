from rest_framework.permissions import BasePermission, SAFE_METHODS

from .models import Membership


class HasOrganizationMembership(BasePermission):
    """Require an active membership; organization scope is resolved per request."""

    def has_permission(self, request, view):
        return bool(
            request.user
            and request.user.is_authenticated
            and Membership.objects.filter(user=request.user, is_active=True).exists()
        )


class IsOrganizationManager(BasePermission):
    allowed_roles = {
        Membership.Role.OWNER,
        Membership.Role.ADMIN,
        Membership.Role.MANAGER,
    }

    def has_permission(self, request, view):
        if not request.user or not request.user.is_authenticated:
            return False
        return Membership.objects.filter(
            user=request.user,
            is_active=True,
            role__in=self.allowed_roles,
        ).exists()


def membership_for(user, organization):
    if not getattr(user, "is_authenticated", False):
        return None

    return Membership.objects.filter(
        user_id=user.pk,
        organization=organization,
        is_active=True,
    ).first()


def accessible_locations(user, organization):
    membership = membership_for(user, organization)
    if not membership:
        return None
    if membership.role in {Membership.Role.OWNER, Membership.Role.ADMIN}:
        return organization.locations.filter(is_active=True)
    return membership.locations.filter(is_active=True)
