# Inventory transaction workflows

The branch stock ledger is append-only. Each stock movement and its materialized balance update occur in one PostgreSQL transaction while the affected balance row is locked.

## Purchase receiving

Create a purchase order with a supplier, destination branch and product lines. A different OWNER, ADMIN or MANAGER approves it. A STOREKEEPER or manager posts one or more receipts with a client-generated `idempotency_key` and line IDs/quantities. The API records a receipt header and immutable receipt lines, appends stock movements and updates received quantities atomically. Repeating the same key and payload returns the original receipt; reusing the key with a different payload is rejected. Orders transition through DRAFT, APPROVED, PART_RECEIVED and RECEIVED. Only unreceived orders can be cancelled.

## Inter-branch transfers

A transfer request has two distinct branches in the same organization. A manager with access to both branches approves it and cannot approve their own request. Dispatch removes stock from the source branch. The destination records actual received quantities for every line. A short delivery requires a reason and transitions to RECEIVED_WITH_DISCREPANCY. Only the quantity physically received is added to destination stock; the missing quantity and explanation remain on the transfer line and in the audit log. A transfer cannot be edited after dispatch.

## Controlled stock adjustments

A storekeeper or manager submits a reference, reason and non-zero quantity delta per unique product. The request stays PENDING and does not alter stock. A different OWNER, ADMIN or MANAGER approves or rejects it. Approval posts immutable adjustment movements. Rejection requires a review note and leaves balances untouched. Insufficient stock rejects the whole approval transaction.

## Opening stock import

Opening stock is imported once per product and branch. The endpoint accepts JSON rows or a UTF-8 CSV upload with `sku,quantity` columns, plus `location`, `reference` and `idempotency_key`. All rows are validated before posting. Products must belong to the active organization, may appear once, have positive quantities and have no existing stock movement history at that branch. The entire import is atomic. Repeated idempotency keys are accepted only if the complete payload matches.

Example CSV:

```csv
sku,quantity
CEM-001,250
STEEL-12MM,80
```

## API routes

All routes are under `/api/v2/operations/` and require authentication plus `X-Organization-ID`.

| Workflow | Routes |
|---|---|
| Purchase orders | `GET/POST purchase-orders/`, `POST purchase-orders/{id}/approve/`, `POST purchase-orders/{id}/receive/`, `POST purchase-orders/{id}/cancel/` |
| Receipts | `GET purchase-receipts/` |
| Transfers | `GET/POST transfers/`, `POST transfers/{id}/approve/`, `reject/`, `cancel/`, `dispatch/`, `receive/` |
| Adjustments | `GET/POST adjustments/`, `POST adjustments/{id}/approve/`, `reject/` |
| Opening stock | `GET/POST opening-stock-imports/` |

A purchase receipt body contains `idempotency_key` and `lines: [{ "purchase_order_line": 123, "quantity": "12.000" }]`. Transfer receipt uses `lines: [{ "transfer_line": 123, "received_quantity": "9.000", "discrepancy_reason": "..." }]`. Adjustment creation uses `lines: [{ "product": 123, "quantity_delta": "-2.000" }]`.

## PostgreSQL concurrency tests

The `PostgreSQLConcurrentStockTests` use independent database connections and synchronized worker threads. They verify two simultaneous sales cannot oversell a balance and concurrent retries with the same idempotency key create one movement. These tests intentionally skip on SQLite; a SQLite pass is not evidence of PostgreSQL row-lock correctness.

Run against a configured PostgreSQL database:

```bash
python manage.py migrate
python manage.py test operations
```

Stock balances and ledger entries are read-only in Django admin. Use the domain services for every stock mutation.
