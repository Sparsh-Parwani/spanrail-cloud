# `@spanrail/sdk` (v0.2.0)

Zero-dependency TypeScript ingestion & inline guardrail SDK for **Spanrail Cloud** — multi-tenant AI agent observability, inline pre-LLM/pre-tool guardrails, and Human-in-the-Loop governance.

- Runtime dependencies: `0` (native `fetch`, `AbortSignal.timeout`, Web Crypto `crypto.subtle` & `randomUUID`)
- Outputs: Dual ESM + CJS + TypeScript `.d.ts`
- Built-in serialized flush mutex, `maxQueueSize` backpressure cap, exponential retry backoff + `Retry-After` header support, `Idempotency-Key` headers, 16 KB span attribute capping, OpenTelemetry `gen_ai.*` semantic convention attributes, in-process `guardTool` & `createGuardrailMiddleware`, full Vercel AI SDK `7+` `createAISDKLifecycleObserver`, external HITL approval client (`requestApproval`, `getApproval`, `awaitApproval`), and Web Crypto `verifyHitlWebhookSignature`.

## Install

```bash
pnpm add @spanrail/sdk
```

## Quickstart (Inline Guardrails + Vercel AI SDK 7+)

```ts
import {
  createAISDKLifecycleObserver,
  createSpanrail,
  verifyHitlWebhookSignature,
} from "@spanrail/sdk";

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

// 1. In-process pre-LLM PII redaction & spend cap middleware
const middleware = spanrail.createGuardrailMiddleware({
  redactPii: true,
  maxSpendMicrocents: 25_000,
  trace,
});

// 2. In-process loop breaker wrapping tool execution BEFORE step N burns tokens
const issueRefund = spanrail.guardTool(
  "issue_refund",
  async (args: { orderId: string; amountCents: number }) => ({ ok: true, ...args }),
  { redactPii: true, maxIdenticalToolCalls: 3, trace }
);

// 3. External HITL checkpoint creation & polling
const pending = await spanrail.requestApproval({
  toolName: "issue_refund",
  riskReason: "Refund exceeds $500 automated cap",
  estimatedImpactCents: 142_000,
  proposedPayload: { order_id: "ORD-88412", amount_cents: 142_000 },
  callbackUrl: "https://api.example.com/webhooks/spanrail-hitl",
});

// 4. Verify inbound X-Spanrail-Signature webhooks with your tenant whsec_* secret
const verified = await verifyHitlWebhookSignature({
  rawBody: '{"event":"hitl.checkpoint.decided"}',
  signatureHeader: "t=1765400000,v1=...",
  secret: process.env.SPANRAIL_WEBHOOK_SECRET!,
});
```

## Author

Sparsh Parwani (`https://github.com/Sparsh-Parwani`) · MIT License