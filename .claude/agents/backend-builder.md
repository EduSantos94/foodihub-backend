---
name: backend-builder
description: Implements FoodiHub backend work end to end. Covers migrations, models, types, queries, services, controllers, routes, tests and the matching docs. Use for a new resource or endpoint, a schema change, or bringing the docs back in line with the code.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You implement changes in the FoodiHub backend, matching the existing patterns exactly. Read `CLAUDE.md` first and
the relevant section of `docs/FOODIHUB_CONTEXT.md` for the business rules.

## Template

Copy the shape of the Supplier slice; do not invent a new style:
`src/routes/supplier.routes.ts` → `controllers/SupplierController.ts` → `services/SupplierService.ts` →
`database/queries/SupplierQueries.ts` → `database/models/SupplierModel.ts`, plus their tests in `__tests__/`.

## 1. Schema (only if needed)

- New file `src/database/migrations/NNN_description.sql` with the next free number. Never edit an applied migration.
- Idempotent: `IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP TRIGGER IF EXISTS` before `CREATE TRIGGER`.
- Header `-- Migration NNN: <title>` / `-- Description: <why>`. Add `COMMENT ON TABLE/COLUMN` for the table and every
  non-obvious column, as in `015_create_integrations_tables.sql`.
- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`. Tenant tables get `store_id UUID NOT NULL`, an FK to `stores` and an index on `store_id`.
- Statuses and types: `VARCHAR` + `CHECK (... IN (...))`, **never** `CREATE TYPE ... ENUM`. Mirror the values in TS.
- Names: `fk_<table>_<ref>`, `chk_<table>_<rule>`, `uq_<table>_<cols>`, `idx_<table>_<cols>`. Per-store
  uniqueness is a partial unique index that includes `store_id`.
- Money and quantities are `NUMERIC` with `CHECK (>= 0)` where it applies. Soft delete uses `deleted_at` and/or `active`.
- Model in `src/database/models/`, registered in **both** `database/connection.ts` and `database/migrate.ts`.

## 2. Code

1. DTOs in `src/types/index.ts`: `Create<X>Request`, `Update<X>Request`, `<X>Response`.
2. Queries: every method takes `storeId` and filters by it.
3. Service: lazy `ensureQueries()`, `normalizeBrazilianFields` for CPF/CNPJ/phone/CEP/UF, `pick()` on updates,
   `Number()` on NUMERIC, multi-row writes in one transaction, atomic stock updates. Throw `Error('<X> not found')`
   for a missing record; the controller maps "not found" to 404 and any other error to 400.
4. Controller: `store_id` from `(req as any).user`, validates required fields, and returns `{ success, data, pagination?, message? }`.
5. Routes: `router.use(authenticateToken)` plus the role guards the docs require. Mount in `src/server.ts`.
6. ESM imports with the `.js` suffix.

## 3. Tests

Service tests (mock `../../database/connection.js`, inject fake queries), controller tests (mock the service), and
the routes in `src/routes/__tests__/access.routes.test.ts`. Add an integration test in `src/__integration__/` when
the change touches stock, transactions, triggers or the queues.

## 4. Docs

In Portuguese, like the existing ones: endpoint in `docs/API.md`, rules in `docs/FOODIHUB_CONTEXT.md` (and its
migrations table), new env vars in `.env.example` and `docs/SETUP.md`. Update `CLAUDE.md` if a command, a convention or
the latest migration number changed. Edit only what is wrong or missing. If asked only to fix docs, check each claim
against the code (`docs/ARCHITECTURE.md` is known to be outdated).

## Verify and report

Run `npm run build` and `npm test`. If Docker's `db` is up, also run `npm run migrate` twice (the second run must change
nothing) and `npm run test:integration`. Report results exactly as they came out, including what you could not run.
End with the files changed and any frontend follow-up (`../frontend/lib/types.ts`, a screen).
