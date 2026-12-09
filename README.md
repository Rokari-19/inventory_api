# Inventory API

Django REST Framework API for a multi-branch building-materials inventory operation.

## Setup

Use Python 3.13+ and PostgreSQL 16+.

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Configure DB_NAME, DB_USER, DB_PASS, DB_HOST, DB_PORT and Django security settings.
python manage.py migrate
python manage.py createsuperuser
python manage.py runserver
```

The operations API is mounted at `/api/v2/operations/`. It requires DRF token or session authentication and the `X-Organization-ID` header. Organization, branch and membership provisioning is administrator-controlled.

Stock balances are materialized projections. Every mutation must pass through transaction services that lock the affected PostgreSQL balance row and append a stock movement. Direct balance and ledger mutation is disabled in Django admin. Do not use the legacy `/api/v1/` core endpoints for branch stock.

See [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) for receiving, transfers, adjustments, opening-stock import and PostgreSQL concurrency tests.

## Tests

```bash
python manage.py test operations
```

The concurrent oversell and idempotency tests run only on PostgreSQL. CI provisions PostgreSQL 16 and runs migration drift checks, Django checks and the full operations test suite.
