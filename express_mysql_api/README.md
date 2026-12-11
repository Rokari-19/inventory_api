# Inventory API — Express (TypeScript) + MySQL 8.0+

Full TypeScript/Express + MySQL 8.0.16+ rebuild of the Django/DRF + PostgreSQL Inventory API, preserving all `/api/v1/` (Djoser auth + legacy `core`) and `/api/v2/operations/` contracts, HTTP status codes, decimal string formatting, pagination envelopes, idempotency guarantees, and row-locking concurrency semantics.

## Requirements

- Node.js 22+
- MySQL 8.0.16+ (InnoDB with `CHECK` constraint enforcement)

## Setup

```bash
cp .env.example .env
# Edit DB_HOST, DB_PORT, DB_USER, DB_PASS, DB_NAME, DB_TEST_NAME
npm install
npm run migrate
npm run dev
```

Optional seed (creates an `OWNER` user, default organization, and `MAIN` branch):

```bash
npm run seed
```

## Scripts

- `npm run typecheck` — TypeScript check
- `npm run build` — Compile to `dist/`
- `npm run migrate` — Create database if missing and apply SQL migrations
- `npm test` — Run full Vitest suite (auth, legacy core, operations workflows, and concurrent MySQL oversell/idempotency tests)
