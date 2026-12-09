# Spanrail Cloud

Open-source, multi-tenant **AI agent observability, inline guardrail, real-time Human-in-the-Loop (HITL) governance, and prompt-diff evaluation platform**, structured as a `pnpm` monorepo (`apps/web` + publishable `@spanrail/sdk`).

Built by **Sparsh Parwani** (`https://sparshparwaniportfolio.vercel.app`).

## Architecture Highlights

- **Zero-Auth Ephemeral Sandbox + Multi-Tenant Organizations:** First visit transparently provisions an isolated 24h TTL sandbox backed by a shared immutable 10,000-row Postgres fixture partition merged via SQL CTE with per-sandbox `sandbox_trace_overrides` (zero mutations to shared rows). Signed-in users operate inside isolated Better Auth organizations with custom RBAC (`owner`, `admin`, `approver`, `viewer`) and hashed `sr_live_*` ingestion keys.
- **10,000-Row Virtualized Ledger & GPU Waterfall Inspector (`/`):** Keyset cursor pagination (`GET /api/v1/traces`), `@tanstack/react-table` + `@tanstack/react-virtual` + `@tanstack/react-query`, URL-synced faceted filters, `Cmd+K` command palette, and slide-over span waterfalls with `0ms` optimistic Star/Review rollback verification.
- **Stateless Durable HITL Approval Queue (`/hitl`):** Multi-step agents instrumented with `@spanrail/sdk` pause cleanly in Postgres `hitl_checkpoints` and stream via indexed cursor-polling SSE (`GET /api/hitl/stream`, zero PgBouncer `LISTEN/NOTIFY` dependency) until operators press `A` (Approve), `E` (Edit JSON diff), or `R` (Reject & bounded retry) with optimistic locking (`409` on concurrent edits).
- **Hybrid Prompt-Diff Evals (`/evals`):** Side-by-side `v14` vs `v15` diffing with NDJSON streaming across server-capped Gemini, ephemeral in-memory BYOK (`OpenAI` / `Anthropic` / `Google`), or deterministic replay fallback.
- **Metered Billing & Idempotent Webhooks (`/billing`):** Atomic Postgres trace quota checks (`402 Payment Required` when exhausted), Polar.sh sandbox integration, and strict transactional `ON CONFLICT (webhook_id) DO NOTHING` deduplication verifiable live via the Idempotency Replay Test.

## Local Setup

1. Install workspace packages:

    pnpm install

2. Copy `.env.example` to `apps/web/.env.local` and fill Neon Postgres (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`), `BETTER_AUTH_SECRET`, `SANDBOX_COOKIE_SECRET`, `CRON_SECRET`, Polar sandbox credentials, and optional Gemini key.
3. Apply Drizzle migrations, seed the 10,000-row fixture partition, and capture real Postgres query plans:

    pnpm --filter web db:migrate
    pnpm --filter web db:seed
    pnpm --filter web db:explain -- --write

4. Verify build and test suites:

    pnpm --filter @spanrail/sdk test
    pnpm --filter @spanrail/sdk build
    pnpm --filter web lint
    pnpm --filter web typecheck
    pnpm --filter web test
    pnpm --filter web build

5. Run Playwright E2E against a dedicated Neon `test` branch production build:

    pnpm --filter web start
    pnpm --filter web test:e2e