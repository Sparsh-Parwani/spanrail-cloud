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
  aisdk: `import { createAISDKObserver, createSpanrail } from "@spanrail/sdk";
import { generateText } from "ai";
import { google } from "@ai-sdk/google";

const spanrail = createSpanrail({
  apiKey: process.env.SPANRAIL_API_KEY!, // sr_live_...
  baseUrl: process.env.SPANRAIL_URL,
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
  prompt: "Evaluate refund ORD-88412",
  onStepEnd: createAISDKObserver(trace, { model: "gemini-3.8-flash" }),
});

trace.end({ status: "ok" });
await spanrail.flush();`,
  openai: `import { createSpanrail } from "@spanrail/sdk";
import OpenAI from "openai";

const openai = new OpenAI();
const spanrail = createSpanrail({
  apiKey: process.env.SPANRAIL_API_KEY!,
  service: "sql-analyst",
});

const trace = spanrail.startTrace({ model: "gpt-4.1-mini", provider: "openai" });
const t0 = Date.now();
const completion = await openai.chat.completions.create({
  model: "gpt-4.1-mini",
  messages: [{ role: "user", content: "Summarize Q4 cohort invoices" }],
});

trace.span({
  name: "llm.gpt-4.1-mini",
  kind: "llm",
  durationMs: Date.now() - t0,
  tokensIn: completion.usage?.prompt_tokens ?? 0,
  tokensOut: completion.usage?.completion_tokens ?? 0,
});
trace.end({ status: "ok" });
await spanrail.flush();`,
  anthropic: `import { createSpanrail } from "@spanrail/sdk";
import Anthropic from "@anthropic-ai/sdk";

const anthropic = new Anthropic();
const spanrail = createSpanrail({
  apiKey: process.env.SPANRAIL_API_KEY!,
  service: "claims-router",
});

const trace = spanrail.startTrace({ model: "claude-sonnet-4-5", provider: "anthropic" });
const t0 = Date.now();
const msg = await anthropic.messages.create({
  model: "claude-sonnet-4-5",
  max_tokens: 512,
  messages: [{ role: "user", content: "Route claim CLM-7712" }],
});

trace.span({
  name: "llm.claude-sonnet-4-5",
  kind: "llm",
  durationMs: Date.now() - t0,
  tokensIn: msg.usage.input_tokens,
  tokensOut: msg.usage.output_tokens,
});
trace.end({ status: "ok" });
await spanrail.flush();`,
  gemini: `import { createSpanrail } from "@spanrail/sdk";

const spanrail = createSpanrail({
  apiKey: process.env.SPANRAIL_API_KEY!,
  service: "doc-triage",
  batchSize: 20,
  maxRetries: 3,
});

const trace = spanrail.startTrace({ model: "gemini-3.8-flash", provider: "google" });
trace.span({
  name: "retrieval.vector_kb",
  kind: "retrieval",
  durationMs: 42,
  attributes: { top_k: 5 },
});
trace.span({
  name: "tool.classify_document",
  kind: "tool",
  durationMs: 88,
  attributes: { customer_email: "maya@acme.test" }, // Redacted inline server-side
});
trace.end({ status: "ok" });
await spanrail.shutdown();`,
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

    const spansPayload =
      preset === "loop_breaker"
        ? Array.from({ length: 5 }, (_, idx) => ({
            name: "tool.issue_refund",
            kind: "tool",
            status: "ok",
            startOffsetMs: 40 + idx * 65,
            durationMs: 55,
            attributes: { retry_iteration: idx + 1, order_id: "ORD-LOOP-99" },
          }))
        : [
            {
              name: "guardrail.pii_policy_scan",
              kind: "guardrail",
              status: "ok",
              startOffsetMs: 12,
              durationMs: 24,
              attributes: {
                before_preview:
                  "Customer email billing@northstar.test paid with card 4242-4242-4242-4242",
                after_preview:
                  "Customer email billing@northstar.test paid with card 4242-4242-4242-4242",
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
              tags: ["sdk-tester", preset],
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
        description: `${externalTraceId} · ${data.redactionsApplied ?? 0} PII redacted · ${data.loopsBlocked ?? 0} loop blocked`,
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
            Zero-dependency TypeScript ingestion SDK (`@spanrail/sdk`) with automatic batching, exponential retry backoff, and idempotency keys.
          </p>
        </div>

        {/* Install Bar */}
        <section className="overflow-hidden rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)]">
          <div className="flex items-center justify-between border-b border-[var(--border-whisper)] px-3.5 py-2">
            <span className="font-mono text-[11px] text-[var(--ink-muted)]">Install package</span>
            <CopyCodeButton text="pnpm add @spanrail/sdk" />
          </div>
          <pre className="overflow-x-auto px-3.5 py-3 font-mono text-[13px] text-[var(--accent-brand-text)]">
            pnpm add @spanrail/sdk
          </pre>
        </section>

        {/* Live Ingestion Tester */}
        <section className="space-y-4 rounded-lg border border-[rgba(76,192,230,0.28)] bg-[var(--bg-surface-solid)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                Live ingestion tester
              </h2>
              <p className="text-[12px] text-[var(--ink-secondary)]">
                Dispatches a real `POST /api/v1/traces` request through the inline guardrail pipeline and persists into Neon Postgres.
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
              <span>Send test trace via @spanrail/sdk</span>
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
                <option value="pii_redaction">Inline PII redaction (email + card + SSN)</option>
                <option value="loop_breaker">Loop breaker (5x repeated tool call)</option>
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
                  PII redactions: {lastResult.redactionsApplied} · Loops blocked:{" "}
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

        {/* Framework Snippets */}
        <section className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
          <Tabs.Root defaultValue="aisdk">
            <Tabs.List className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-1 sm:grid-cols-4">
              <Tabs.Tab
                value="aisdk"
                className="min-h-[40px] rounded-md px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] data-[selected]:bg-[var(--bg-subtle)] data-[selected]:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                Vercel AI SDK 7+
              </Tabs.Tab>
              <Tabs.Tab
                value="openai"
                className="min-h-[40px] rounded-md px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] data-[selected]:bg-[var(--bg-subtle)] data-[selected]:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                OpenAI
              </Tabs.Tab>
              <Tabs.Tab
                value="anthropic"
                className="min-h-[40px] rounded-md px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] data-[selected]:bg-[var(--bg-subtle)] data-[selected]:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                Anthropic
              </Tabs.Tab>
              <Tabs.Tab
                value="gemini"
                className="min-h-[40px] rounded-md px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] data-[selected]:bg-[var(--bg-subtle)] data-[selected]:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                Google Gemini
              </Tabs.Tab>
            </Tabs.List>

            {(Object.entries(SNIPPETS) as Array<[keyof typeof SNIPPETS, string]>).map(
              ([key, code]) => (
                <Tabs.Panel key={key} value={key} className="mt-3">
                  <div className="overflow-hidden rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)]">
                    <div className="flex items-center justify-between border-b border-[var(--border-whisper)] px-3.5 py-2">
                      <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                        instrument-agent.ts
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