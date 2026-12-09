<div align="center">

# Spanrail Cloud

**Open-source, multi-tenant AI agent observability, inline guardrails, real-time Human-in-the-Loop governance, and prompt-diff evaluations — paired with `@spanrail/sdk`.**

[![CI](https://github.com/Sparsh-Parwani/spanrail-cloud/actions/workflows/ci.yml/badge.svg)](https://github.com/Sparsh-Parwani/spanrail-cloud/actions/workflows/ci.yml)
[![Next.js 16.5](https://img.shields.io/badge/Next.js-16.5-050b0f?style=flat&logo=nextdotjs&logoColor=f0f5f7)](https://nextjs.org)
[![Drizzle + Neon Postgres](https://img.shields.io/badge/Postgres-Neon%20%2B%20Drizzle-0c2430?style=flat&color=2ea8d1)](https://neon.tech)
[![License: MIT](https://img.shields.io/badge/License-MIT-0d2621?style=flat&color=34d399)](LICENSE)

[**Live Cloud Sandbox**](https://spanrail-cloud.vercel.app) · [**Marketing Site**](https://spanrail.vercel.app) · [**`@spanrail/sdk`**](packages/sdk) · [**Postgres Query Plans**](docs/QUERY_PLANS.md)

</div>

<!-- VIDEO SLOT: Edit on GitHub.com and drag-and-drop your <10 MB H.264 .mp4 onto a blank line right below this comment (keep it bare and outside <div>/<table> for GitHub Mobile compatibility). -->


https://github.com/user-attachments/assets/44414d0c-a543-4024-ac20-8a29744daadd


---

## Why Spanrail Cloud

Production tool-calling agents fail silently on PII leaks, infinite tool loops, and unreviewed high-stakes side effects (refunds, production SQL writes, wire payouts). Spanrail Cloud sits inline with agent execution via `@spanrail/sdk` to inspect every span, intercept risky tool calls cleanly across stateless serverless requests, and evaluate prompt regressions against real schemas.

## Visual Walkthrough

### Desktop (`1440×900` — Traces Ledger, Waterfall Inspector & HITL Queue)

<!-- SCREENSHOT 1: Drag-and-drop your 10,000-row Traces Ledger + Slide-Over Waterfall Inspector screenshot below -->
<img width="1917" height="1078" alt="ledger-waterfall" src="https://github.com/user-attachments/assets/24693c34-ac13-4975-bb51-506f22ead292" />

<!-- SCREENSHOT 2: Drag-and-drop your HITL Queue JSON Payload Diff screenshot below -->
<img width="1917" height="1078" alt="hitl-diff" src="https://github.com/user-attachments/assets/5d1ff86b-eb96-41a7-9d16-c96de5d1e350" />

<!-- SCREENSHOT 3: Drag-and-drop your Prompt-Diff Evals (v14 vs v15) screenshot below -->
<img width="1917" height="1078" alt="evals-diff" src="https://github.com/user-attachments/assets/3b4089d5-a783-404b-a272-51332bbce762" />

### Mobile (`390×844` — Native Thumb-Zone Navigation & Stacked Cards)

| Mobile Traces Ledger & Bottom Dock | HITL approval queue |
| :---: | :---: |
| <img width="816" height="1600" alt="Traces-mobile" src="https://github.com/user-attachments/assets/cd81948d-7ebf-42a0-ba50-49aa95227863" /> | <img width="817" height="1600" alt="HITL-mobile" src="https://github.com/user-attachments/assets/7f62485f-7609-4ac1-8a11-9d786a5981cc" /> |

## Core Capabilities

| Surface | Engineering Implementation | Route |
| --- | --- | --- |
| **10,000-Row Virtualized Ledger** | Keyset cursor pagination (`started_at, id`), `@tanstack/react-table` + `@tanstack/react-virtual` + `@tanstack/react-query`, URL-synced facets, GPU-composited span waterfall drawer (`?trace=<id>`), `0ms` optimistic Star/Review rollback | [`/`](https://spanrail-cloud.vercel.app) |
| **Live HITL Approval Queue** | Stateless Postgres checkpoint state machine pushed over indexed cursor-polling SSE (`GET /api/hitl/stream`, `Last-Event-ID` reconnect), `J`/`K`/`A`/`E`/`R` shortcuts, live JSON diff editor, optimistic version locking (`409`) | [`/hitl`](https://spanrail-cloud.vercel.app/hitl) |
| **Hybrid Prompt-Diff Evals** | Side-by-side `Prompt v14` vs `Prompt v15` diff, NDJSON streaming across server-capped Gemini, ephemeral in-memory BYOK (`OpenAI` / `Anthropic` / `Google`), or deterministic replay fallback with PII/JSON/policy graders | [`/evals`](https://spanrail-cloud.vercel.app/evals) |
| **`@spanrail/sdk` Ingestion** | Zero-runtime-dependency TypeScript SDK (`fetch`, `AbortSignal.timeout`, Web Crypto `randomUUID`), dual ESM/CJS/d.ts, exponential retry + jitter, `Idempotency-Key`, 16 KB span attribute cap, Vercel AI SDK `7+` observer | [`/sdk`](https://spanrail-cloud.vercel.app/sdk) |
| **Metered Billing & Idempotency** | Atomic SQL trace quota enforcement (`402` when exhausted), Polar.sh sandbox checkout/portal (`reference_id`), transactional `ON CONFLICT (webhook_id) DO NOTHING` deduplication + live Idempotency Replay Test | [`/billing`](https://spanrail-cloud.vercel.app/billing) |
| **Policies, RBAC & API Keys** | Better Auth `1.7+` organizations (`owner`, `admin`, `approver`, `viewer`), hashed `sr_live_*` API keys (`@better-auth/api-key`), live PII/loop-breaker/spend toggles, and a `503` failure-injection switch | [`/settings`](https://spanrail-cloud.vercel.app/settings) |

## Architecture

```mermaid
flowchart LR
  SDK["@spanrail/sdk / Demo Agent"] -->|POST /api/v1/traces| Guard["Inline Guardrails (PII + Loop Breaker)"]
  Guard -->|Atomic Quota Check| PG[("Neon Postgres")]
  Guard -->|"Async usage event"| Polar["Polar.sh Sandbox"]
  Agent["Vercel AI SDK 7+ Agent"] -->|Policy Violation| CP["hitl_checkpoints (PENDING_APPROVAL)"]
  CP -->|Indexed Cursor SSE| Queue["/hitl Operator Inbox"]
  Queue -->|A / E / R Server Action| Resume["Stateless Resumption + Spans"]
  Resume --> PG
```

## Key Architectural Decisions

1. **Zero-Auth Sandbox via Immutable 10k Base + Overlay CTE:** First-time visitors immediately enter an isolated `24h` TTL sandbox backed by a shared immutable `10,000`-trace / `21,200`-span fixture partition (`is_fixture_base = true`) merged in Postgres via SQL CTE with per-sandbox `sandbox_trace_overrides`. Visitors get instant full-scale telemetry without duplicating 10,000 rows per session or mutating shared fixture data.
2. **Stateless Serverless HITL Pause/Resume:** `POST /api/agent/run` never holds an HTTP/LLM stream open waiting for a human click. It persists `PENDING_APPROVAL` into Postgres and returns `202 Accepted`; operators resume execution later in a fresh Server Action guarded by optimistic locking (`WHERE version = $expectedVersion`).
3. **Neon-Safe SSE Without `LISTEN/NOTIFY`:** `GET /api/hitl/stream` uses indexed Postgres cursor polling (`seq`, `updated_at`) + `Last-Event-ID` reconnect across `55s` serverless windows so it remains reliable over Neon PgBouncer pooled connections.
4. **Strict Transactional Webhook Idempotency:** Every Polar webhook and replay test executes `INSERT INTO billing_webhook_events ... ON CONFLICT (webhook_id) DO NOTHING RETURNING id` inside the exact database transaction that updates `org_billing_meters`, guaranteeing zero double quota grants on duplicate deliveries.

## `@spanrail/sdk` Quickstart

```bash
pnpm add @spanrail/sdk
```

```ts
import { createAISDKObserver, createSpanrail } from "@spanrail/sdk";
import { google } from "@ai-sdk/google";
import { generateText } from "ai";

const spanrail = createSpanrail({
  apiKey: process.env.SPANRAIL_API_KEY!, // sr_live_...
  baseUrl: "https://spanrail-cloud.vercel.app",
  service: "refund-agent",
  environment: "production",
});

const trace = spanrail.startTrace({
  model: "gemini-3.8-flash",
  provider: "google",
  promptVersion: "v15",
});

await generateText({
  model: google("gemini-3.8-flash"),
  prompt: "Evaluate enterprise refund ORD-88412",
  onStepEnd: createAISDKObserver(trace, { model: "gemini-3.8-flash" }),
});

trace.end({ status: "ok" });
await spanrail.flush();
```

## Verification & Quality Gate

- **Unit Suites (Vitest):** SDK batching/backoff/idempotency/attribute-capping tests (`packages/sdk`) plus inline PII/loop-breaker guardrails, RBAC permission boundaries, cross-tenant IDOR denial, HITL `409` optimistic locking, and duplicate webhook deduplication (`apps/web`).
- **End-to-End Release Gate (Playwright vs Production Build + Neon `test` Branch):** 6/6 automated browser specs verifying `/api/health`, zero-auth sandbox boot + URL filter persistence, HITL payload edit & hard-reload persistence, `503` optimistic rollback, cross-sandbox IDOR `404` + forged API key `401`, billing duplicate webhook idempotency, and `0px` horizontal overflow at `390×844`.
- **Real Postgres Query Plans:** Captured verbatim with `EXPLAIN (ANALYZE, BUFFERS)` in [`docs/QUERY_PLANS.md`](docs/QUERY_PLANS.md).

## Monorepo Layout & Local Setup

```text
spanrail-cloud/
├── apps/web/       # Next.js 16.5 App Router, Drizzle ORM, Better Auth, Polar.sh, Playwright
├── packages/sdk/   # Zero-dependency @spanrail/sdk (ESM + CJS + d.ts via tsup)
└── docs/           # Verbatim EXPLAIN (ANALYZE, BUFFERS) Postgres query plans
```

Copy `.env.example` to `apps/web/.env.local` with your Neon Postgres URLs, Better Auth secret, and Polar sandbox credentials, then run:

```powershell
pnpm install
pnpm --filter web db:migrate
pnpm --filter web db:seed
pnpm --filter @spanrail/sdk build
pnpm --filter web dev
```

## Author

Built by **Sparsh Parwani** · [Portfolio](https://sparshparwaniportfolio.vercel.app) · [GitHub](https://github.com/Sparsh-Parwani)
