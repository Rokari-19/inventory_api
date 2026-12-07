# Inventory platform: production hardening notes

## Scope delivered in this branch

This branch introduces an organization-scoped operations domain alongside the original `core` API. It adds branch/location membership, catalogue data, supplier records, location-specific stock balances, an append-only stock movement ledger, purchase-order receiving primitives, sales completion, transfer dispatch/receipt services, and basic ledger tests.

## Important deployment sequence

1. Review the data model and agree on the client's actual operating rules.
2. Configure a production secret, `DEBUG=False`, explicit `ALLOWED_HOSTS`, trusted origins, HTTPS and restrictive CORS.
3. Configure PostgreSQL using environment variables.
4. Run `python manage.py check --deploy`.
5. Generate and review migrations: `python manage.py makemigrations operations`.
6. Apply migrations: `python manage.py migrate`.
7. Create organizations, locations, memberships, categories, units and products through a controlled onboarding process.
8. Run tests and verify a database backup can be restored before onboarding live stock.

## Operational invariants

- Product, category, unit, supplier, location and transaction records must belong to the same organization.
- Stock changes must go through transactional services, not direct balance edits.
- Ledger entries are append-only at the application layer; do not expose update/delete endpoints.
- Stock cannot become negative.
- Every stock mutation requires an idempotency key.
- Sales and transfers must be completed through explicit state transitions.
- Organization membership and location assignment must be checked server-side.

## Known implementation boundary

This is a foundation, not a finished ERP or a verified production deployment. The API currently exposes catalogue, stock read, movement read and sales draft/completion endpoints. Purchase-order and transfer models/services are present but their full request/approval/receiving API, adjustment approval workflow, accounting integration, barcode scanning, notifications, pagination/filter policy, and operational dashboards still require implementation and acceptance testing.

The current legacy `core` endpoints remain in the project for backwards compatibility. Do not expose them in production until they have been retired or secured and migrated. Global DRF authentication defaults are applied, but organization scoping for the legacy endpoints is not a substitute for the new operations API's explicit membership checks.
