# Inventory Operations API

A Django REST Framework API for multi-branch building-materials inventory. The operations domain is organization-scoped and uses a stock movement ledger as the source of truth for all quantity changes.

## Stack

- Python 3.10+
- Django 5.1 and Django REST Framework
- PostgreSQL for production
- Djoser token authentication
- Organization and branch membership with role-based access
- Vite/React client: [inventory-frontend](https://github.com/Rokari-19/inventory-frontend)

## Local setup

Create and activate a virtual environment, then install dependencies:

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

Edit `.env` with a real local PostgreSQL URL and a development-only secret. For example:

```dotenv
DJANGO_SECRET_KEY=local-only-secret
DJANGO_DEBUG=True
DJANGO_ALLOWED_HOSTS=localhost,127.0.0.1
DATABASE_URL=postgres://inventory_user:password@127.0.0.1:5432/inventory_db
CORS_ALLOWED_ORIGINS=http://localhost:5173
CSRF_TRUSTED_ORIGINS=http://localhost:5173
```

A local SQLite database is used only when `DJANGO_DEBUG=True` and no database URL or PostgreSQL settings are supplied. Use PostgreSQL for concurrency tests and every production deployment. Configuration is loaded with `django-environ`; no separate `python-dotenv` dependency is required.

Apply the committed schema, create an administrator, and start the server:

```bash
python manage.py migrate
python manage.py createsuperuser
python manage.py runserver
```

The admin interface is at `/admin/`. Provision the organization, locations, memberships, catalogue categories, units, products, and suppliers there. Membership locations must belong to the same organization. An OWNER or ADMIN membership can access all active locations in that organization.

## Authentication and organization context

Log in through Djoser:

```http
POST /api/v1/token/login/
Content-Type: application/json

{"username": "your-user", "password": "your-password"}
```

Send the returned token with every API request:

```http
Authorization: Token <auth_token>
X-Organization-ID: <organization_id>
```

First call `GET /api/v2/operations/organizations/` to retrieve the organizations the authenticated user belongs to, their role, and their assigned locations. Every other operations endpoint requires a valid `X-Organization-ID` value. A missing or unauthorized organization returns 403.

## API surface

All routes below are prefixed by `/api/v2/operations/`. List endpoints use DRF page-number pagination (`count`, `next`, `previous`, `results`).

| Resource | Methods / actions |
|---|---|
| `organizations/` | GET memberships for the signed-in user |
| `locations/` | GET accessible branches |
| `products/` | GET, POST, PATCH; supports `search`, `category`, `active` |
| `categories/` | GET, POST, PATCH |
| `units/` | GET, POST, PATCH |
| `suppliers/` | GET, POST, PATCH; supports `search` |
| `stock/` | GET balances; filters `location`, `product`, `low_stock=true` |
| `opening-balances/` | POST one-time opening quantity |
| `movements/` | GET immutable stock ledger; filters `location`, `product`, `movement_type` |
| `purchase-orders/` | GET, POST; `{id}/approve/`, `{id}/receive/`, `{id}/cancel/` |
| `transfers/` | GET, POST; `{id}/approve/`, `{id}/reject/`, `{id}/dispatch/`, `{id}/receive/`, `{id}/cancel/` |
| `adjustments/` | GET, POST; `{id}/approve/`, `{id}/reject/` |
| `sales/` | GET, POST; `{id}/complete/`, `{id}/void/` |
| `audit-events/` | GET immutable event history |

The complete browsable schema is available at `/api/v2/swagger/` and `/api/v2/redoc/`.

### Transaction payload examples

Create a purchase order:

```json
{
  "supplier": 2,
  "destination": 1,
  "reference": "PO-2026-0001",
  "lines": [
    {"product": 4, "ordered_quantity": "100", "unit_cost": "7900.00"}
  ]
}
```

Receive against the order using the purchase order line ID returned by the API. The idempotency key identifies the receipt request; retries must reuse the same key and identical body:

```json
{
  "idempotency_key": "receipt-uuid-from-client",
  "lines": [{"line": 15, "quantity": "60"}]
}
```

Create and receive a transfer:

```json
{
  "reference": "TR-2026-0001",
  "source": 1,
  "destination": 2,
  "lines": [{"product": 4, "quantity": "20"}]
}
```

```json
{
  "lines": [
    {"line": 27, "received_quantity": "19", "discrepancy_reason": "One bag torn in transit"}
  ]
}
```

A discrepancy reason is required whenever the received amount is less than the dispatched amount. The difference remains visible as an in-transit/discrepancy quantity on the transfer line; receiving does not silently add the missing stock.

### Roles

- OWNER / ADMIN: organization-wide access and approval.
- MANAGER: branch-scoped catalogue, purchasing, transfer, adjustment, and sales management.
- STOREKEEPER: branch-scoped stock operations, receiving, dispatch, and adjustment requests.
- SALES: branch-scoped product/stock reads and sales.
- AUDITOR: branch-scoped reads and audit history.

Catalogue writes are restricted to OWNER, ADMIN, and MANAGER. Purchase-order and transfer creation/approval require management roles. Stock adjustments are requested by OWNER, ADMIN, MANAGER, or STOREKEEPER, but approval/rejection requires OWNER, ADMIN, or MANAGER. Sale voiding is management-only.

## Stock integrity rules

- StockBalance is a materialized balance, not a write interface.
- Every stock change must be performed through a transaction service which locks the balance row and appends a StockMovement.
- Negative balances are rejected in service logic and by database constraint.
- The StockMovement ledger has no API update/delete route and is read-only in Django admin.
- Purchase receipt retries are idempotent by a client-generated key and immutable receipt record.
- Transfer partial receipts require a line-level discrepancy reason.
- Adjustments are pending until approved; approval posts all lines atomically.
- Voiding a completed sale appends reversal movements. It never edits or deletes the original sale movements.
- Transaction and audit records are read-only in Django admin.

## Legacy API

The old, unscoped `core` routes are deliberately not mounted. They remain in the repository for historical reference but must not be re-enabled for a multi-tenant deployment. Djoser authentication remains under `/api/v1/`.

## Tests and deployment

Run:

```bash
python manage.py makemigrations --check --dry-run
python manage.py migrate
python manage.py check
python manage.py test
```

Review [the production readiness checklist](docs/PRODUCTION_READINESS.md) before using real stock data. Run concurrency tests against PostgreSQL, not SQLite.
