# `@spanrail/sdk` (v0.3.0)

Zero-dependency TypeScript ingestion & inline guardrail SDK for **Spanrail Cloud** — multi-tenant AI agent observability, inline pre-LLM/pre-tool guardrails, and Human-in-the-Loop governance.

- Runtime dependencies: `0` (native `fetch`, `AbortSignal.timeout`, Web Crypto `crypto.subtle` & `randomUUID`)
- Outputs: Dual ESM + CJS + TypeScript `.d.ts`
- Built-in serialized flush mutex, `maxQueueSize` backpressure cap, exponential retry backoff + `Retry-After` header support, `Idempotency-Key` headers, 16 KB span attribute capping, OpenTelemetry `gen_ai.*` semantic convention attributes, in-process `guardTool` & `createGuardrailMiddleware`, full Vercel AI SDK `7+` `createAISDKLifecycleObserver`, external HITL approval client (`requestApproval` with safe retries, `getApproval`, `awaitApproval` with growing waits), and Web Crypto `verifyHitlWebhookSignature`.

## Install

```bash
git clone https://github.com/Sparsh-Parwani/spanrail-cloud.git
cd spanrail-cloud
pnpm install --frozen-lockfile
pnpm --filter @spanrail/sdk build
pnpm --filter @spanrail/sdk pack --pack-destination C:/dev/spanrail-sdk-package
# In your own project:
pnpm add C:/dev/spanrail-sdk-package/spanrail-sdk-0.3.0.tgz
```

The public npm package is not published. The checkout/tarball workflow above is the supported external setup. Publishing requires a separate reviewed release. Use the tarball from the remediation branch until these changes merge.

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

// 3. Ask a person. Your code decides when; the limits in Settings are for the demo agent only.
const pending = await spanrail.requestApproval({
  idempotencyKey: "refund-ORD-88412", // the same key never makes a second request
  toolName: "issue_refund",
  riskReason: "Refund is over our $500 limit",
  estimatedImpactCents: 142_000,
  proposedPayload: { order_id: "ORD-88412", amount_cents: 142_000 },
  callbackUrl: "https://api.example.com/webhooks/spanrail-hitl",
});
const decision = await spanrail.awaitApproval(pending.checkpointId, { timeoutMs: 3_600_000 });

// 4. Do the work and report it. checkpointId connects the result to the request.
if (decision.state === "APPROVED" || decision.state === "EDITED_APPROVED") {
  const work = spanrail.startTrace({ model: "none", provider: "custom", checkpointId: pending.checkpointId });
  try {
    await issueRefund({ orderId: "ORD-88412", amountCents: 142_000 });
    work.end({ status: "ok" });
  } catch (error) {
    work.end({ status: "error" });
    throw error;
  }
}

// 5. Verify inbound X-Spanrail-Signature webhooks with your tenant whsec_* secret
const verified = await verifyHitlWebhookSignature({
  rawBody: '{"event":"hitl.checkpoint.decided"}',
  signatureHeader: "t=1765400000,v1=...",
  secret: process.env.SPANRAIL_WEBHOOK_SECRET!,
});
```

## Author

Sparsh Parwani (`https://github.com/Sparsh-Parwani`) · MIT License
## Delivery and run boundaries

`flush()` reports failed delivery. Retryable network/429/5xx batches stay in bounded memory with the same idempotency key for the next flush. `pendingCount()` includes retained items; `deliveryFailureCount()` counts failed item deliveries, and `droppedCount()` counts overflow, permanent HTTP failures, and enqueue after shutdown. Configure `onDeliveryError(result)` for automatic flushes; without it the client logs a warning. Await `shutdown()` before your process ends and inspect its result; use host `waitUntil` where applicable.

If a script simply finishes without it, the client still sends what is left, for at most `exitFlushTimeoutMs` (5 seconds). `flushOnExit: false` turns this off. A server or container is stopped with SIGTERM: call `shutdown()` in your own handler, or set `flushOnSignals: true` if nothing else in the process handles SIGTERM and SIGINT. The client then sends what is left and ends the process. `process.exit()` and a crash leave no time to send: set `spoolDir` to a private folder and the unsent traces are written there, then sent by the next client with the same address and key. The files hold trace content. A process that is killed at once (SIGKILL, power loss) still loses what was in memory.

Create one trace per agent run and pass that same trace to every `guardTool` wrapper in the run. This shares alternating-tool detection and isolates concurrent runs. Without a trace, wrappers redact inputs but do not retain cross-call loop history. Call/step telemetry uses model-call events as the usage authority when those hooks are wired; step-only observers remain supported.

SDK checkpoint decisions authorize or reject work. APPROVED and EDITED_APPROVED permit your worker to execute the effective payload; REJECTED and EXPIRED do not. Spanrail does not execute your tool or infer settlement/completion from approval or webhook delivery. Report actual tool outcomes through telemetry: pass `checkpointId` to `startTrace`, `trace.span` or `guardTool`, and the request shows "worker succeeded" or "worker failed". A span that names a request speaks for it; otherwise the status of the trace counts. A success is final, a failure can be replaced by a later report. Over OTLP, set the span attribute `spanrail.checkpoint_id`. Demo checkpoints and deterministic evaluations are simulations and cannot pass the real CI endpoint.

## Waiting for a decision

`requestApproval` repeats a request that got no answer, a 408, a 429 or a 5xx, always with the same `Idempotency-Key`. The server returns the first request again instead of making a second one (`deduplicated: true`). Without an `idempotencyKey` of your own, each call gets a new one, so a restarted worker that asks again makes a new request. The same key with different content is refused with a 422. This needs a server from this version or later.

`awaitApproval` first waits `pollIntervalMs` (1.5 seconds) and then half as long again each time, up to `maxPollIntervalMs` (30 seconds). Set both to the same value for a fixed pace. A rate limit, a 5xx or a lost connection does not end the wait; a wrong key does.

## Messages to your server

With a `callbackUrl`, Spanrail sends `hitl.checkpoint.decided` or `hitl.checkpoint.expired` (its `decision` is `null`). A message that does not get a 2xx answer is tried again after 1, 5 and 15 minutes, then 1, 2, 4, 6 and 12 hours, and then given up. Each try is signed again, so its time is fresh. A message can arrive twice: `deliveryId` in the body and the `X-Spanrail-Delivery` header stay the same.

A confidence or an amount you do not send is saved as not given. It is never filled in.
