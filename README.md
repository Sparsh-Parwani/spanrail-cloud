<div align="center">

# Spanrail Cloud

**Open-source, multi-tenant AI agent observability, inline guardrails, real-time Human-in-the-Loop governance, and prompt-diff evaluations — paired with `@spanrail/sdk` v0.2.**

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
| **10,000-Row Virtualized Ledger** | Zero-`Seq Scan` pushed-down Hybrid CTE (`DESC NULLS LAST`), `@tanstack/react-table` + `@tanstack/react-virtual` + `@tanstack/react-query`, `pg_trgm` GIN search, GPU-composited span waterfall drawer (`?trace=<id>`), trace-to-eval promotion, `0ms` optimistic Star/Review rollback | [`/`](https://spanrail-cloud.vercel.app) |
| **Live HITL Approval Queue & External API** | Stateless Postgres checkpoint state machine pushed over visibility-aware SSE (`GET /api/hitl/stream`), external SDK endpoints (`POST /api/v1/hitl/checkpoints`, `GET /api/v1/hitl/checkpoints/[id]`), SSRF-safe signed `whsec_*` HMAC webhooks, WCAG 2.1.4 modifier chords (`Alt+A`/`Alt+E`/`Alt+X`, `Alt+N`), atomic optimistic version locking (`409`) | [`/hitl`](https://spanrail-cloud.vercel.app/hitl) |
| **Hybrid Prompt-Diff Evals & CI Gate** | Side-by-side `Prompt v14` vs `Prompt v15` diff + output diff inspector, custom `eval_test_cases` dataset (`mustContain`/`mustNotContain`/PII/JSON graders), NDJSON streaming across server-capped Gemini, ephemeral BYOK, or deterministic replay, plus CI API (`POST /api/v1/evals/run`) | [`/evals`](https://spanrail-cloud.vercel.app/evals) |
| **`@spanrail/sdk` v0.2 & OTLP GenAI** | Zero-dependency TypeScript SDK with in-process `guardTool` & `createGuardrailMiddleware` (pre-LLM Luhn PII masking, loop abort, spend cap), full Vercel AI SDK 7+ lifecycle observer, `verifyHitlWebhookSignature`, and standard OTLP/HTTP GenAI ingestion (`POST /api/v1/otlp/v1/traces`) | [`/sdk`](https://spanrail-cloud.vercel.app/sdk) |
| **Metered Billing & Idempotency** | Atomic SQL trace quota enforcement (`402` when exhausted) with automatic monthly rollover, server-verified Polar.sh checkout (`createOrgCheckoutAction`), payer-to-org admin verification, and transactional `ON CONFLICT (webhook_id) DO NOTHING` deduplication | [`/billing`](https://spanrail-cloud.vercel.app/billing) |
| **Policies, Semantic Cache, RBAC & Keys** | Better Auth `1.7+` organizations (`owner`, `admin`, `approver`, `viewer`) with DB-backed rate limiting, hashed `sr_live_*` API keys, rotatable `whsec_*` webhook signing secrets, wired `semantic_cache_entries`, and a `503` failure-injection switch | [`/settings`](https://spanrail-cloud.vercel.app/settings) |

## Architecture

```mermaid
flowchart LR
  SDK["@spanrail/sdk v0.2 / OTLP GenAI"] -->|"POST /api/v1/traces"| Guard["Inline Guardrails (Luhn PII + Loop Breaker)"]
  Guard -->|"Idempotency + Atomic Quota"| PG[("Neon Postgres")]
  Guard -->|"Async usage event"| Polar["Polar.sh Sandbox"]
  Agent["Vercel AI SDK 7+ Agent"] -->|"Semantic Cache / Policy Gate"| CP["hitl_checkpoints (PENDING_APPROVAL)"]
  CP -->|"Indexed Cursor SSE"| Queue["/hitl Operator Inbox"]
  Queue -->|"Alt+A / Alt+E / Alt+X"| Resume["Atomic Resumption + Signed whsec_* Webhook"]
  Resume --> PG
```

## `@spanrail/sdk` v0.2 Quickstart

```bash
pnpm add @spanrail/sdk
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

Copy `.env.example` to `apps/web/.env.local` with your Neon Postgres URLs, `>= 32`-char `BETTER_AUTH_SECRET` & `SANDBOX_COOKIE_SECRET`, and Polar sandbox credentials, then run:

```powershell
pnpm install
pnpm --filter web db:migrate
pnpm --filter web db:extensions
pnpm --filter web db:seed
pnpm --filter @spanrail/sdk build
pnpm --filter web dev
```

## Author

Built by **Sparsh Parwani** · [Portfolio](https://sparshparwaniportfolio.vercel.app) · [GitHub](https://github.com/Sparsh-Parwani)
