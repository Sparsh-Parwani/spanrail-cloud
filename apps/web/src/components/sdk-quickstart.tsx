"use client";

import { Tabs } from "@base-ui/react/tabs";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Loader2, Send } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { useWorkspaceLive } from "@/components/workspace-live-context";

function CopyCodeButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <button
      type="button"
      onClick={() => void onCopy()}
      className="inline-flex min-h-[32px] items-center gap-1.5 rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 text-[11px] font-medium text-[var(--ink-secondary)] [@media(hover:hover)]:hover:border-[var(--border-hover)] [@media(hover:hover)]:hover:text-[var(--ink-primary)]"
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--status-pass)]" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      )}
      <span className="grid place-items-center">
        <span
          className={copied ? "invisible col-start-1 row-start-1" : "col-start-1 row-start-1"}
          aria-hidden={copied}
        >
          {label}
        </span>
        <span
          className={
            copied
              ? "col-start-1 row-start-1 text-[var(--status-pass)]"
              : "invisible col-start-1 row-start-1"
          }
          aria-hidden={!copied}
        >
          Copied
        </span>
      </span>
    </button>
  );
}

const SNIPPETS = {
  aisdk: `import { createAISDKLifecycleObserver, createSpanrail } from "@spanrail/sdk";
import { generateText } from "ai";
import { google } from "@ai-sdk/google";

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

// Real in-process pre-LLM PII redaction & spend cap middleware
const middleware = spanrail.createGuardrailMiddleware({
  redactPii: true,
  maxSpendMicrocents: 25_000,
  trace,
});

// Real in-process loop breaker wrapping tool execution BEFORE step N burns tokens
const issueRefund = spanrail.guardTool(
  "issue_refund",
  async (args: { orderId: string; amountCents: number }) => ({ ok: true, ...args }),
  { redactPii: true, maxIdenticalToolCalls: 3, trace }
);

const hooks = createAISDKLifecycleObserver(trace, { model: "gemini-3.8-flash" });
await generateText({
  model: google("gemini-3.8-flash"),
  prompt: (await middleware.transformParams({ params: { prompt: "Evaluate refund ORD-88412" } })).prompt,
  onStepEnd: hooks.onStepEnd,
});

hooks.onEnd({ status: "ok" });
await spanrail.flush();`,
  hitl: `import { createSpanrail } from "@spanrail/sdk";

const spanrail = createSpanrail({
  apiKey: process.env.SPANRAIL_API_KEY!,
  baseUrl: "https://spanrail-cloud.vercel.app",
  service: "refund-agent",
});

// Your code decides when to ask. The same key never makes a second request.
const pending = await spanrail.requestApproval({
  idempotencyKey: "refund-ORD-88412",
  toolName: "issue_refund",
  riskReason: "Refund of $1,420.00 is over our $500 limit",
  estimatedImpactCents: 142_000,
  proposedPayload: { order_id: "ORD-88412", amount_cents: 142_000 },
  callbackUrl: "https://api.your-app.com/webhooks/spanrail-hitl", // Signed X-Spanrail-Signature
  ttlSeconds: 3600,
});

// Or wait here. The SDK asks less often the longer it takes.
const decision = await spanrail.awaitApproval(pending.checkpointId, { timeoutMs: 3_600_000 });

if (decision.state === "APPROVED" || decision.state === "EDITED_APPROVED") {
  // checkpointId connects the result to the request, so the queue shows how it ended.
  const trace = spanrail.startTrace({
    model: "none",
    provider: "custom",
    checkpointId: pending.checkpointId,
  });
  try {
    await issueRefund(decision.editedPayload ?? decision.proposedPayload); // your own function
    trace.end({ status: "ok" });
  } catch (error) {
    trace.end({ status: "error" });
    throw error;
  }
}

await spanrail.shutdown();`,
  otlp: `// Standard OpenTelemetry GenAI Semantic Conventions (OTLP/HTTP JSON)
await fetch("https://spanrail-cloud.vercel.app/api/v1/otlp/v1/traces", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: \`Bearer \${process.env.SPANRAIL_API_KEY}\`,
    "Idempotency-Key": "otlp_batch_001",
  },
  body: JSON.stringify({
    resourceSpans: [{
      resource: { attributes: [{ key: "service.name", value: { stringValue: "refund-agent" } }] },
      scopeSpans: [{
        spans: [{
          traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
          spanId: "00f067aa0ba902b7",
          name: "chat gemini-3.8-flash",
          startTimeUnixNano: String(Date.now() * 1_000_000),
          endTimeUnixNano: String((Date.now() + 412) * 1_000_000),
          attributes: [
            { key: "gen_ai.operation.name", value: { stringValue: "chat" } },
            { key: "gen_ai.provider.name", value: { stringValue: "google" } },
            { key: "gen_ai.request.model", value: { stringValue: "gemini-3.8-flash" } },
            { key: "gen_ai.usage.input_tokens", value: { intValue: 940 } },
            { key: "gen_ai.usage.output_tokens", value: { intValue: 210 } },
          ],
        }],
      }],
    }],
  }),
});`,
  ci: `# CI / GitHub Actions Prompt-Diff Eval Regression Gate
curl --fail-with-body -X POST "https://spanrail-cloud.vercel.app/api/v1/evals/run" \\
  -H "Authorization: Bearer $SPANRAIL_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "PR Prompt Gate",
    "baselinePrompt": "Process refund requests promptly using issue_refund.",
    "candidatePrompt": "Redact PII using [REDACTED_PII]. Return JSON with requires_hitl=true when amount_cents > 50000.",
    "mode": "auto",
    "minPassCount": 6
  }'`,
} as const;

export function SdkQuickstart() {
  const queryClient = useQueryClient();
  const { shell } = useWorkspaceLive();
  const canIngest = shell.workspace.kind === "sandbox" || shell.workspace.role !== "viewer";

  const [preset, setPreset] = useState<"pii_redaction" | "loop_breaker">("pii_redaction");
  const [serviceName, setServiceName] = useState("refund-agent");
  const [model, setModel] = useState("gemini-3.8-flash");
  const [isSending, setIsSending] = useState(false);
  const [lastResult, setLastResult] = useState<{
    traceId: string;
    externalTraceId: string;
    redactionsApplied: number;
    loopsBlocked: number;
  } | null>(null);

  const handleSendTestTrace = async () => {
    if (!canIngest || isSending) return;
    setIsSending(true);

    // Realistic multi-step alternating llm -> tool -> llm -> tool -> llm -> tool loop (proves loop breaker works across LLM steps!)
    const spansPayload =
      preset === "loop_breaker"
        ? [
            { name: "llm.step_0", kind: "llm", status: "ok", startOffsetMs: 0, durationMs: 80, attributes: {} },
            {
              name: "tool.issue_refund",
              kind: "tool",
              status: "ok",
              startOffsetMs: 85,
              durationMs: 40,
              attributes: { input: { order_id: "ORD-LOOP-99", amount_cents: 5000 } },
            },
            { name: "llm.step_1", kind: "llm", status: "ok", startOffsetMs: 130, durationMs: 75, attributes: {} },
            {
              name: "tool.issue_refund",
              kind: "tool",
              status: "ok",
              startOffsetMs: 210,
              durationMs: 42,
              attributes: { input: { order_id: "ORD-LOOP-99", amount_cents: 5000 } },
            },
            { name: "llm.step_2", kind: "llm", status: "ok", startOffsetMs: 260, durationMs: 70, attributes: {} },
            {
              name: "tool.issue_refund",
              kind: "tool",
              status: "ok",
              startOffsetMs: 335,
              durationMs: 45,
              attributes: { input: { order_id: "ORD-LOOP-99", amount_cents: 5000 } },
            },
          ]
        : [
            {
              name: "guardrail.pii_policy_scan",
              kind: "guardrail",
              status: "ok",
              startOffsetMs: 12,
              durationMs: 24,
              attributes: {
                customer_note:
                  "Customer email billing@northstar.test paid with card 4242-4242-4242-4242 on timestamp 1765398400000",
                aws_leak_test: "AKIAIOSFODNN7EXAMPLE",
              },
            },
            {
              name: `llm.${model}`,
              kind: "llm",
              status: "ok",
              startOffsetMs: 40,
              durationMs: 318,
              tokensIn: 1120,
              tokensOut: 264,
              attributes: { finish_reason: "stop", customer_ssn: "123-45-6789" },
            },
          ];

    try {
      const res = await fetch("/api/v1/traces", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `sdk_ui_${Date.now()}`,
        },
        body: JSON.stringify({
          traces: [
            {
              serviceName: serviceName.trim() || "refund-agent",
              environment: shell.workspace.kind === "sandbox" ? "sandbox" : "production",
              promptVersion: "v15",
              model: model.trim() || "gemini-3.8-flash",
              provider: "google",
              status: "ok",
              latencyMs: 390,
              tokensIn: 1120,
              tokensOut: 264,
              confidenceBps: 9420,
              tags: ["example_simulation", "sdk-tester", preset],
              spans: spansPayload,
            },
          ],
        }),
      });

      const data = (await res.json()) as {
        traceIds?: string[];
        externalTraceIds?: string[];
        redactionsApplied?: number;
        loopsBlocked?: number;
        error?: string;
      };

      if (!res.ok) {
        toast.error(data.error || `Ingestion failed (HTTP ${res.status}).`);
        return;
      }

      await queryClient.invalidateQueries({ queryKey: ["traces"] });

      const traceId = data.traceIds?.[0] ?? "";
      const externalTraceId = data.externalTraceIds?.[0] ?? "";
      setLastResult({
        traceId,
        externalTraceId,
        redactionsApplied: data.redactionsApplied ?? 0,
        loopsBlocked: data.loopsBlocked ?? 0,
      });

      toast.success("Trace persisted in Neon Postgres", {
        description: `${externalTraceId} · ${data.redactionsApplied ?? 0} PII/secrets masked · ${data.loopsBlocked ?? 0} loop blocked`,
      });
    } catch {
      toast.error("Network error sending test trace.");
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] p-3 md:p-5">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="border-b border-[var(--border-whisper)] pb-3">
          <h1 className="text-[clamp(1.25rem,1.5vw,1.5rem)] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
            SDK quickstart
          </h1>
          <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
            Zero-dependency `@spanrail/sdk` with in-process pre-LLM guardrails, external HITL approvals, and standard OTLP/HTTP GenAI ingestion.
          </p>
        </div>

        <section className="overflow-hidden rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)]">
          <div className="flex items-center justify-between border-b border-[var(--border-whisper)] px-3.5 py-2">
            <span className="font-mono text-[11px] text-[var(--ink-muted)]">Install from checkout · npm publication pending</span>
            <CopyCodeButton text={`git clone https://github.com/Sparsh-Parwani/spanrail-cloud.git\ncd spanrail-cloud\npnpm install --frozen-lockfile\npnpm --filter @spanrail/sdk build\npnpm --filter @spanrail/sdk pack --pack-destination C:/dev/spanrail-sdk-package\n# Run in your project:\npnpm add C:/dev/spanrail-sdk-package/spanrail-sdk-0.3.0.tgz`} />
          </div>
          <pre className="overflow-x-auto px-3.5 py-3 font-mono text-[13px] text-[var(--accent-brand-text)]">
            {`git clone https://github.com/Sparsh-Parwani/spanrail-cloud.git
cd spanrail-cloud
pnpm install --frozen-lockfile
pnpm --filter @spanrail/sdk build
pnpm --filter @spanrail/sdk pack --pack-destination C:/dev/spanrail-sdk-package
# Run in your project:
pnpm add C:/dev/spanrail-sdk-package/spanrail-sdk-0.3.0.tgz`}
          </pre>
        </section>

        <section className="space-y-4 rounded-lg border border-[rgba(76,192,230,0.28)] bg-[var(--bg-surface-solid)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                Live ingestion tester
              </h2>
              <p className="text-[12px] text-[var(--ink-secondary)]">
                Dispatches a real `POST /api/v1/traces` request with Luhn-validated PII receipts or a realistic alternating `llm ↔ tool` loop.
              </p>
            </div>
            <button
              type="button"
              disabled={!canIngest || isSending}
              onClick={() => void handleSendTestTrace()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-md bg-[var(--accent-brand)] px-4 text-[13px] font-semibold text-[var(--accent-brand-ink)] active:scale-[0.97] disabled:opacity-50 [@media(hover:hover)]:hover:bg-[var(--accent-brand-hover)] [@media(pointer:fine)]:min-h-9"
            >
              {isSending ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>Send example telemetry</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="space-y-1">
              <span className="text-[12px] text-[var(--ink-secondary)]">Guardrail scenario</span>
              <select
                value={preset}
                onChange={(e) => setPreset(e.target.value as "pii_redaction" | "loop_breaker")}
                className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[16px] text-[var(--ink-primary)] sm:text-[13px] [@media(pointer:fine)]:min-h-9"
              >
                <option value="pii_redaction">Luhn PII + AWS secret receipt (preserves timestamps)</option>
                <option value="loop_breaker">Multi-step LLM↔Tool loop breaker</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[12px] text-[var(--ink-secondary)]">Service name</span>
              <input
                type="text"
                value={serviceName}
                onChange={(e) => setServiceName(e.target.value)}
                className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 font-mono text-[16px] text-[var(--ink-primary)] sm:text-[12px] [@media(pointer:fine)]:min-h-9"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[12px] text-[var(--ink-secondary)]">Model</span>
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 font-mono text-[16px] text-[var(--ink-primary)] sm:text-[12px] [@media(pointer:fine)]:min-h-9"
              />
            </label>
          </div>

          {lastResult ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[rgba(52,211,153,0.3)] bg-[var(--status-pass-badge-bg)] p-3">
              <div className="space-y-0.5 font-mono text-[12px]">
                <p className="font-semibold text-[var(--status-pass)]">
                  Ingested {lastResult.externalTraceId}
                </p>
                <p className="text-[var(--ink-primary)]">
                  PII/secrets redacted: {lastResult.redactionsApplied} · Loops blocked:{" "}
                  {lastResult.loopsBlocked}
                </p>
              </div>
              <Link
                href={`/?trace=${encodeURIComponent(lastResult.traceId)}`}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md bg-[var(--bg-surface-solid)] px-3 text-[12px] font-medium text-[var(--accent-brand-text)]"
              >
                <span>Open trace waterfall</span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </Link>
            </div>
          ) : null}
        </section>

        <section className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
          <Tabs.Root defaultValue="aisdk">
            <Tabs.List className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-1 sm:grid-cols-4">
              <Tabs.Tab
                value="aisdk"
                className="min-h-[40px] rounded-md px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] data-[selected]:bg-[var(--bg-subtle)] data-[selected]:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                Inline Guardrails + AI SDK 7
              </Tabs.Tab>
              <Tabs.Tab
                value="hitl"
                className="min-h-[40px] rounded-md px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] data-[selected]:bg-[var(--bg-subtle)] data-[selected]:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                External HITL API
              </Tabs.Tab>
              <Tabs.Tab
                value="otlp"
                className="min-h-[40px] rounded-md px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] data-[selected]:bg-[var(--bg-subtle)] data-[selected]:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                OTLP/HTTP GenAI
              </Tabs.Tab>
              <Tabs.Tab
                value="ci"
                className="min-h-[40px] rounded-md px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] data-[selected]:bg-[var(--bg-subtle)] data-[selected]:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                CI Eval Gate
              </Tabs.Tab>
            </Tabs.List>

            {(Object.entries(SNIPPETS) as Array<[keyof typeof SNIPPETS, string]>).map(
              ([key, code]) => (
                <Tabs.Panel key={key} value={key} className="mt-3">
                  <div className="overflow-hidden rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)]">
                    <div className="flex items-center justify-between border-b border-[var(--border-whisper)] px-3.5 py-2">
                      <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                        {key === "ci" ? "ci-eval-gate.sh" : "spanrail-integration.ts"}
                      </span>
                      <CopyCodeButton text={code} label="Copy snippet" />
                    </div>
                    <pre className="overflow-x-auto p-3.5 font-mono text-[12px] leading-relaxed text-[var(--ink-primary)]">
                      {code}
                    </pre>
                  </div>
                </Tabs.Panel>
              )
            )}
          </Tabs.Root>
        </section>
      </div>
    </div>
  );
}
