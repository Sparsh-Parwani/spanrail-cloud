<div align="center">

# Spanrail Cloud

**Open-source, multi-tenant AI agent observability, inline guardrails, real-time Human-in-the-Loop governance, and prompt-diff evaluations — paired with `@spanrail/sdk` v0.3.**

[![CI](https://github.com/Sparsh-Parwani/spanrail-cloud/actions/workflows/ci.yml/badge.svg)](https://github.com/Sparsh-Parwani/spanrail-cloud/actions/workflows/ci.yml)
[![Next.js 16.5](https://img.shields.io/badge/Next.js-16.5-050b0f?style=flat&logo=nextdotjs&logoColor=f0f5f7)](https://nextjs.org)
[![Drizzle + Neon Postgres](https://img.shields.io/badge/Postgres-Neon%20%2B%20Drizzle-0c2430?style=flat&color=2ea8d1)](https://neon.tech)
[![License: MIT](https://img.shields.io/badge/License-MIT-0d2621?style=flat&color=34d399)](LICENSE)

[**Live Cloud Sandbox**](https://spanrail-cloud.vercel.app) · [**Marketing Site**](https://spanrail.vercel.app) · [**`@spanrail/sdk`**](packages/sdk) · [**Postgres Query Plans**](docs/QUERY_PLANS.md)

</div>



https://github.com/user-attachments/assets/ac746ef2-c8fd-4d9a-9def-074e4b33304c


---

## Why Spanrail Cloud

Production tool-calling agents fail silently on PII leaks, infinite tool loops, and unreviewed high-stakes side effects (refunds, production SQL writes, wire payouts). Spanrail Cloud sits inline with agent execution via `@spanrail/sdk` to inspect every span, intercept risky tool calls cleanly across stateless serverless requests, and evaluate prompt regressions against real schemas.

## Visual Walkthrough

### Desktop (`1440×900` — Traces Ledger, Waterfall Inspector & HITL Queue)

#### 1. 10,000-Row Virtualized Ledger & Slide-Over Waterfall Inspector
<img src="https://github.com/user-attachments/assets/733a9de9-d4ba-4141-a8ce-e2e1c3fe3391" width="100%" />

#### 2. Live HITL Approval Queue & JSON Payload Diff
<img src="https://github.com/user-attachments/assets/14810291-3dad-4199-b3e6-79cdd3b11649" width="100%" />

#### 3. Hybrid Prompt-Diff Evals (`v14` vs `v15`)
<img src="https://github.com/user-attachments/assets/dff3b78a-ede7-4660-8d92-ecaa63832630" width="100%" />

### Mobile (`390×844` — Native Thumb-Zone Navigation & Stacked Cards)

<table align="center">
  <tr>
    <th align="center">Mobile Traces Ledger &amp; Bottom Dock</th>
    <th align="center">Mobile HITL Approval Queue</th>
  </tr>
  <tr>
    <td align="center">
      <img src="https://github.com/user-attachments/assets/a79e2f69-943d-460d-bc39-51b0aaae4188" width="50%" />
    </td>
    <td align="center">
      <img src="https://github.com/user-attachments/assets/5ac6b21f-45b1-4a90-a75d-7d2a4b71ce90" width="50%" />
    </td>
  </tr>
</table>

## Core Capabilities

| Surface | Engineering Implementation | Route |
| --- | --- | --- |
| **10,000-Row Virtualized Ledger** | Captured query-plan evidence for pushed-down Hybrid CTE (`DESC NULLS LAST`), `@tanstack/react-table` + `@tanstack/react-virtual` + `@tanstack/react-query`, `pg_trgm` GIN search, GPU-composited span waterfall drawer (`?trace=<id>`), trace-to-eval promotion, Immediate optimistic Star/Review rollback | [`/`](https://spanrail-cloud.vercel.app) |
| **Live HITL Approval Queue & External API** | Stateless Postgres checkpoint state machine pushed over visibility-aware SSE (`GET /api/hitl/stream`), external SDK endpoints (`POST /api/v1/hitl/checkpoints`, `GET /api/v1/hitl/checkpoints/[id]`), DNS-pinned HTTPS signed `whsec_*` HMAC webhooks, WCAG 2.1.4 modifier chords (`Alt+A`/`Alt+E`/`Alt+X`, `Alt+N`), atomic optimistic version locking (`409`), idempotent requests (`Idempotency-Key`), saved messages retried for about a day, and the worker's own result on each request | [`/hitl`](https://spanrail-cloud.vercel.app/hitl) |
| **Hybrid Prompt-Diff Evals & CI Gate** | Side-by-side `Prompt v14` vs `Prompt v15` diff + output diff inspector, custom `eval_test_cases` dataset (`mustContain`/`mustNotContain`/PII/JSON graders), NDJSON streaming across server-capped Gemini, ephemeral BYOK, or deterministic replay, plus CI API (`POST /api/v1/evals/run`) | [`/evals`](https://spanrail-cloud.vercel.app/evals) |
| **`@spanrail/sdk` v0.3 & OTLP GenAI** | Zero-dependency TypeScript SDK with in-process `guardTool` & `createGuardrailMiddleware` (pre-LLM Luhn PII masking, loop abort, spend cap), full Vercel AI SDK 7+ lifecycle observer, `verifyHitlWebhookSignature`, and standard OTLP/HTTP GenAI ingestion (`POST /api/v1/otlp/v1/traces`) | [`/sdk`](https://spanrail-cloud.vercel.app/sdk) |
| **Metered Billing & Idempotency** | Atomic SQL trace quota enforcement (`402` when exhausted) with automatic monthly rollover, server-verified Polar.sh checkout (`createOrgCheckoutAction`), payer-to-org admin verification, and transactional `ON CONFLICT (webhook_id) DO NOTHING` deduplication | [`/billing`](https://spanrail-cloud.vercel.app/billing) |
| **Policies, Exact Prompt Cache, RBAC & Keys** | Better Auth `1.7+` organizations (`owner`, `admin`, `approver`, `viewer`) with DB-backed rate limiting, hashed `sr_live_*` API keys, rotatable `whsec_*` webhook signing secrets shown once, an exact prompt cache, and a `503` failure-injection switch | [`/settings`](https://spanrail-cloud.vercel.app/settings) |

## Architecture

```mermaid
flowchart LR
  SDK["@spanrail/sdk v0.3 / OTLP GenAI"] -->|"POST /api/v1/traces"| Guard["Inline Guardrails (Luhn PII + Loop Breaker)"]
  Guard -->|"Idempotency + Atomic Quota"| PG[("Neon Postgres")]
  Guard -->|"Async usage event"| Polar["Polar.sh Sandbox"]
  Agent["Demo agent"] -->|"Exact Prompt Cache / Spend and Confidence Limits"| CP["hitl_checkpoints (PENDING_APPROVAL)"]
  Worker["Your agent"] -->|"requestApproval (your code decides when)"| CP
  CP -->|"Indexed Cursor SSE"| Queue["/hitl Operator Inbox"]
  Queue -->|"Alt+A / Alt+E / Alt+X"| Decision["Saved decision + saved message"]
  Decision -->|"Signed webhook, retried for about a day"| Worker
  Worker -->|"Trace with checkpointId"| Result["worker succeeded / worker failed"]
  Result --> Queue
  Decision --> PG
```

The cache is an exact prompt cache: it answers only when the prompt, model, provider and policy are the same. The table keeps its older name, `semantic_cache_entries`.

The spend and confidence limits in Settings apply to the demo agent only. A call from the SDK never triggers them: your own code calls `requestApproval` when it wants a person to decide.

## `@spanrail/sdk` v0.3 Quickstart

```bash
git clone https://github.com/Sparsh-Parwani/spanrail-cloud.git
cd spanrail-cloud
pnpm install --frozen-lockfile
pnpm --filter @spanrail/sdk build
pnpm --filter @spanrail/sdk pack --pack-destination C:/dev/spanrail-sdk-package
# Run from your consuming project:
pnpm add C:/dev/spanrail-sdk-package/spanrail-sdk-0.3.0.tgz
```

```ts
import {
  createAISDKLifecycleObserver,
  createSpanrail,
  verifyHitlWebhookSignature,
} from "@spanrail/sdk";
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

const middleware = spanrail.createGuardrailMiddleware({
  redactPii: true,
  maxSpendMicrocents: 25_000,
  trace,
});

const hooks = createAISDKLifecycleObserver(trace, { model: "gemini-3.8-flash" });
await generateText({
  model: google("gemini-3.8-flash"),
  prompt: (await middleware.transformParams({ params: { prompt: "Evaluate enterprise refund ORD-88412" } })).prompt,
  onStepEnd: hooks.onStepEnd,
});

hooks.onEnd({ status: "ok" });
await spanrail.flush();
```

## Local Setup

Copy `.env.example` to `apps/web/.env.local` with your Neon Postgres URLs, `>= 32`-char `BETTER_AUTH_SECRET` & `SANDBOX_COOKIE_SECRET`, `SECRET_ENCRYPTION_KEYS` (its form is described in the example file; a production server does not start without it), and Polar sandbox credentials, then run:

```powershell
pnpm install
pnpm --filter web db:migrate
pnpm --filter web db:extensions
pnpm --filter web db:seed
pnpm --filter @spanrail/sdk build
pnpm --filter web dev
```

## Releases

A push to `main` goes online through Vercel. The production build ends with `scripts/migrate-on-release.ts`, which applies pending migrations with the settings of production. If one fails, the build fails and the version that is online stays. Other builds skip this step. To update older rows in the same place, set `RELEASE_BACKFILL` to `report`, read the counts in the build log, then set it to `apply` for one more release and remove it.

## Scheduled jobs

`apps/web/vercel.json` runs two jobs once a day, the most a Vercel Hobby plan allows. `/api/cron/hitl-messages` expires overdue approval requests and sends the messages that are due. Between runs, ordinary traffic does the same work: any approval or trace call, a decision, or an open queue. For steady retries without traffic, call that address every few minutes with `Authorization: Bearer <CRON_SECRET>`, from a paid Vercel plan or any other scheduler.

After migrations 0005 to 0008, `pnpm --filter web db:backfill` counts the older rows to update and `--apply` updates them. It writes only when it can open a value that the running app sealed, so create one signing secret in the app first. After that, do not go back to a release from before migration 0005: it cannot read sealed values.

A message from a demo workspace is tried once. Every other workspace gets up to nine tries, and at most two messages of one workspace go out in each round, so a busy one cannot hold up the rest.

## Author

Built by **Sparsh Parwani** · [Portfolio](https://sparshparwaniportfolio.vercel.app) · [GitHub](https://github.com/Sparsh-Parwani)


## Remediation and isolated release checks

See [the finding ledger](docs/REMEDIATION_2026-12-16.md) for all 34 audit findings and validation limits. The [product brief](PRODUCT.md) and [incumbent design system](DESIGN.md) preserve the directed simulated refund workflow.

Use `apps/web/.env.test.local` with `TEST_DATABASE_URL` pointing to an isolated Neon test branch. The test harness rejects the configured application database, never falls back to it, and disables provider/OAuth/billing credentials. Run `pnpm --filter web test:integration` to apply migrations and exercise actual constraints, then `pnpm --filter web test:e2e`. Playwright starts its own guarded local server. CI requires `NEON_TEST_DATABASE_URL`, `TEST_AUTH_SECRET` and `TEST_SANDBOX_SECRET`; configure those test-only secrets before enabling the new database/browser job. These external settings are prepared, not changed here.

New persistent accounts use GitHub. Legacy password sign-in remains; password registration is disabled and this portfolio does not offer email recovery. The stream concurrency cap is best-effort per server process, with durable reconnect limiting. SDK setup uses the checkout/tarball instructions in [the SDK README](packages/sdk/README.md), pending an authorized npm release. External approval records a decision; the customer's worker owns execution. Deterministic simulations never pass the real CI evaluation endpoint.
