# Production readiness checklist

## Implemented in this milestone

- Initial operations schema migration, including the multi-organization catalogue, locations, memberships, products, suppliers, stock balances, movement ledger, purchase orders/receipts, sales, transfers, stock adjustments, and audit events.
- Explicit organization resolution from `X-Organization-ID` with active membership checks.
- Branch scoping for stock, movement, sale, purchase-order, transfer, adjustment, location, and audit reads.
- Role capability checks for catalogue writes, purchasing, transfers, sales, opening balances, and stock adjustment approvals.
- Transactional stock posting with row-level balance locking, negative-stock checks, a unique idempotency key, and a ledger insert inside the same transaction.
- Purchase receipt records with request-level idempotency and immutable line quantities.
- Purchase order creation, approval, partial receipt, and safe cancellation before any receipt.
- Transfer creation, approval/rejection, cancellation before dispatch, dispatch, receipt and line-level discrepancy reasons.
- Adjustment requests with explicit approve/reject transitions.
- One-time opening balance posting, completed-sale voiding through reversal movements, and audit event reads.
- Read-only stock balances, movements, audit, and transaction models in Django admin.
- Production-aware environment configuration, restrictive CORS defaults, PostgreSQL support, and CI configuration.

## Deployment order

1. Create a production secret and set `DJANGO_DEBUG=False`.
2. Set explicit `DJANGO_ALLOWED_HOSTS`, `DATABASE_URL`, `CORS_ALLOWED_ORIGINS`, and `CSRF_TRUSTED_ORIGINS`.
3. Terminate HTTPS at the application ingress/load balancer and preserve the forwarded HTTPS header.
4. Run `python manage.py check --deploy` and review each warning against the actual hosting environment.
5. Back up the production database and verify the restore process.
6. Deploy the app and run `python manage.py migrate`.
7. Provision the organization, locations, memberships, categories, units, products and suppliers through admin.
8. Reconcile physical opening counts, then post opening balances once per product/location.
9. Verify token issuance, tenant boundaries, branch access, and role permissions with non-admin accounts.
10. Run a supervised pilot before recording live orders or sales.

## Operational policies requiring client sign-off

- Who is authorized to approve each purchase order and transfer.
- Whether managers can approve transactions they created.
- How transfer shortages, damage, and in-transit loss are investigated and posted to accounts.
- Whether sale voids are allowed after a day-end close, and who may authorize them.
- Costing method (FIFO, weighted average, or another policy), tax, discounts, customer accounts, and cash reconciliation.
- Whether branches may operate offline and how synchronization conflicts are resolved.
- Retention and export requirements for audit and accounting records.

The current implementation records receipt unit cost on purchase order lines but does not yet implement a valuation layer or accounting journal. It records transfer shortages explicitly on the transfer line and audit event; it does not create a separate claims/payables workflow. Returns are not a full customer-return workflow; the implemented sale void is a full reversal only.

## Validation status and remaining checks

The repository change includes automated workflow tests and a GitHub Actions pipeline, but the code has not been executed in this editing session. Do not interpret a committed workflow as evidence that it has passed; inspect the Actions run after the pull request is opened.

Before production:
- Execute the workflow against PostgreSQL and resolve any migration/test failures.
- Add APIClient tests for every route, tenant isolation, branch isolation, and the full role matrix.
- Add PostgreSQL concurrency tests for simultaneous sale/receipt requests and duplicate idempotency keys.
- Load-test list endpoints with realistic catalogue and ledger sizes; add filtering and indexes based on query plans.
- Define backup schedules, restore drills, monitoring, alerting, and audit export.
- Configure token expiration/revocation policy. The current Djoser token auth uses long-lived DRF tokens.
- Review API throttling and ingress rate limits for the actual user count.
- Review the deployment's CORS and cookie/proxy configuration with its real domains.
- Keep the legacy `core` API unmounted until it is redesigned with organization-level authorization.

## Current limitations

- Organization and membership onboarding is performed by trusted administrators through Django admin; there is no public self-service tenant provisioning endpoint.
- Transfer discrepancy reasons are recorded, but no separate damage claim, investigation, or adjustment approval is generated automatically.
- A sale can be fully voided, but partial returns/refunds are not implemented.
- Product valuation, purchase invoice matching, tax, payment collection, and accounting integrations are not part of this inventory milestone.
- There is no offline-first synchronization contract yet.
