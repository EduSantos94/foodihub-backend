# FoodiHub backend

REST API for a multi-tenant food-store SaaS. Node 24, Express 4, TypeORM 0.3 (no `synchronize`), PostgreSQL 16,
TypeScript (`strict: false`), ESM (`"type": "module"`). The frontend lives in the sibling repo `../frontend`.

Business rules are in `docs/FOODIHUB_CONTEXT.md` (Portuguese). Read it before changing stock, sales, purchases,
permissions or integrations.
`docs/ARCHITECTURE.md` is **partly outdated** (it mentions a `config/` repo and an old folder layout).

## Workspace

- This repo sits next to `../frontend` (a separate git repo with its own `CLAUDE.md`). The parent folder is not a repo.
  A change that spans both repos needs two commits.
- `docker-compose.yml` joins the external network `foodihub_network`. Create it once with `docker network create foodihub_network`.
- Ports: API `3333`, Postgres `5432`, Redis `6379`, web from the frontend `3000` (Docker) or `8081` (Expo dev).
- Production: `deploy/` (Caddy serves the web app and proxies `/api`, `/auth`, `/health` from the same origin, so no CORS is needed).
- Docs are in Brazilian Portuguese. Code, identifiers and comments are in English.

## Commands

```bash
npm run dev                 # tsx watch on src/server.ts (needs Postgres reachable via DB_HOST)
npm run build               # tsc -> dist/ (also the type check; tests are excluded)
npm test                    # unit tests (vitest, everything mocked, no DB)
npx vitest run src/services/__tests__/SaleService.test.ts   # single file
npm run test:integration    # real Postgres, throwaway DB foodihub_inttest (TEST_DB_NAME to change); migrate it first:
                            # DB_HOST=localhost DB_NAME=foodihub_inttest npm run migrate
npm run migrate             # apply pending src/database/migrations/*.sql (tracked in table _migrations)
npm run migrate:seed        # migrations + seeders
npm run platform-admin -- email@x.com [--revoke]   # only way to set users.is_platform_admin
npm run reset-password      # CLI password reset

docker compose up -d --build && docker compose exec -T backend npm run migrate
```

`jest.config.js` and `@types/jest` are leftovers: the test runner is **Vitest**.

## Layout and request flow

`routes/*.routes.ts` → `controllers/*Controller.ts` → `services/*Service.ts` → `database/queries/*Queries.ts` → `database/models/*Model.ts`

- **Routes** attach middleware (`authenticateToken`, `authorizeRole('admin','manager')`, `requireOwnStore`,
  `requirePlatformAdmin`, `requireRegistrationOpen`, rate limits) and call controller methods. Mounted in `src/server.ts`.
- **Controllers** read `(req as any).user.store_id`, validate the body, call the service, and shape the JSON.
  Errors go through a per-controller `handleError`, which maps **by message text**: a message containing
  `not found` → 404, anything else → 400. Throw `new Error('X not found')` so it maps correctly.
- **Services** hold business rules. They lazily build their Queries via `ensureQueries()` →
  `createDataSource()` and map entities to `*Response` DTOs from `src/types/index.ts`.
- **Queries** wrap a TypeORM `Repository` and always filter by `store_id`.
- `src/config/auth.ts` is unused; the real JWT logic is `services/AuthService.ts`.

Response shape: `{ success: true, data, pagination? , message? }` or `{ success: false, error, status_code, timestamp }`.
Lists take `?page=&limit=` (default 1/10) and return `pagination: { page, limit, total, total_pages }`.

**List endpoints** all take `?search=` too: the frontend loads every list 10 at a time with a search field
(`../frontend/docs/SCREENS.md`). In the query, build a QueryBuilder and call `applySearch(qb, search, columns, digitColumns)`
from `utils/search.ts` (every word must match some column, accents and case ignored). End the order with the `id`, so
infinite scroll never repeats or skips a row. Return the names of related records in the list (`customer_name`,
`supplier_name`) instead of making the screen look them up. Cover a new search in `src/__integration__/lists.int.test.ts`.

## Rules to keep

- **Multi-tenancy:** every query filters by `store_id` taken from the JWT, never from the body. Another tenant's id
  answers **404**, not 403, so other stores' records stay hidden.
- **Updates whitelist fields** with `utils/pick.ts`; `store_id`, `is_platform_admin` and similar fields sent in a body are ignored.
- **Brazilian fields** (CPF, CNPJ, including the alphanumeric CNPJ, phone, CEP, UF) are validated and normalized with
  `utils/brazil.ts` `normalizeBrazilianFields`, and stored without punctuation. The frontend's `lib/masks.ts` mirrors this.
- **Roles:** `admin | manager | staff` per store, plus the global `is_platform_admin` flag, which is checked against the DB
  on every call. Categories are global and only platform admins edit them.
- **Auth:** JWT lasts 24h, but `authenticateToken` checks that the user and store are still active (15 s cache).
  After deactivating, call `invalidateAuthCache(userId)` for a user, or `invalidateAuthCache()` for a store (clears everyone).
- **Stock is a single column** (`products.amount`, `supplies.amount`), with no movements table and `CHECK (amount >= 0)`.
  Decrement it atomically: `UPDATE … SET amount = amount - $1 WHERE … AND amount >= $1`. Zero rows means out of stock.
  Every sale decrements, even made-to-order products (there is no "on demand" flag).
- **Sales and purchases** write header, items and the stock change in **one transaction**. The price comes from the product,
  never the client, by its `price_mode` (`services/pricing.ts` `unitPriceFor`; tiers use the product's quantity summed over
  the sale). The one exception: an `open` ("preço combinado") product takes the `unit_price` sent with the item.
  Sales are cancelled, never deleted, and cancelling returns the stock.
- **NUMERIC columns come back as strings** from `pg`, so convert with `Number()` in services.
- Timestamps are `timestamp` without a time zone, holding **UTC**. Every entry point imports `utils/utcTimezone.ts` first
  (the process runs with `TZ=UTC`, so `pg`/TypeORM read and write them unshifted); Brasília days come from `salesSql.ts`/`period.ts`.
  Compute retry and next-run times in SQL (`NOW()`), not in JS.
- Integration secrets are AES-256-GCM encrypted with `INTEGRATION_ENCRYPTION_KEY` (`utils/crypto.ts`, a column transformer).
  They are never returned; the API exposes `has_api_key` and `has_api_secret` instead.

## Migrations

Plain, idempotent SQL in `src/database/migrations/NNN_description.sql`, applied in numeric order. Use the next free
number (currently after `031`, so `032`). Conventions: UUID PKs (`gen_random_uuid()`), statuses and types as `VARCHAR` + `CHECK`
(**never** `CREATE TYPE … ENUM`), `IF NOT EXISTS`, named constraints, soft delete via `deleted_at` and/or `active`.
When you add a table, also add its Model **and** register it in the entity lists of both `database/connection.ts` and `database/migrate.ts`.

## Async machinery

- **Outgoing webhooks:** `SaleService` enqueues `order.*` events in `webhook_events`. `WebhookWorker`/`WebhookDispatcher`
  deliver them with an HMAC signature, retry with backoff, claim jobs with `FOR UPDATE SKIP LOCKED`, and block SSRF
  targets (`WEBHOOK_ALLOW_PRIVATE=true` lifts the block in dev). The worker starts in `server.ts`.
- **Integrations** (`/api/integrations`) only store configuration and send/receive webhooks: there are no iFood/aiqfome
  API connectors. aiqfome orders come in by **file**: `POST /api/sales/import-aiqfome` (`SaleService.importAiqfomeOrders`,
  rules in `services/aiqfomeOrderImport.ts`) creates sales without items (no stock, no webhooks, no customers), keeps the
  marketplace money in `sale_integrations`, and updates an order already imported, unless it was corrected by hand
  (`edited_at`). `PUT /api/sales/:id/aiqfome|items|customer` correct the order, add its products (these take stock) and
  link a customer. Rules in `docs/FOODIHUB_CONTEXT.md`.
- Redis is in compose but nothing in the code uses it yet. Rate limiting is in memory and per process.

## Tests

- Unit tests live in `__tests__/` next to the code. Services mock `../../database/connection.js` and inject a fake
  `queries` object. Controllers mock the service.
- `src/routes/__tests__/access.routes.test.ts` asserts each route's middleware chain. Update it when you add or change routes.
- Integration tests (`src/__integration__/*.int.test.ts`) create a temporary store and remove it afterwards. They run serially.
- Import paths use the `.js` extension (ESM), e.g. `import { X } from '../services/X.js'`.

## Agent skills

`docs/agents/` holds settings that the engineering skills read; it does not contain subagents. Subagents live in `.claude/agents/`.

Subagents and workflow: `backend-builder` implements, `backend-reviewer` reviews (read-only). Before opening a PR to `main`, run `/revisar-pr` on the feature branch:
it runs the build, the tests and `backend-reviewer` on the whole branch.

### Issue tracker

Issues are tracked in this repo's GitHub Issues, using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root, created when first needed. See `docs/agents/domain.md`.
