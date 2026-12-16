"use client";

import { invokeAction } from "@/lib/action-transport";
import { useWorkspaceLive } from "@/components/workspace-live-context";
import { useRouter } from "next/navigation";
import { workspaceCacheScope } from "@/lib/workspace-cache";
import { Dialog } from "@base-ui/react/dialog";
import { Tabs } from "@base-ui/react/tabs";
import { useQuery } from "@tanstack/react-query";
import { m } from "framer-motion";
import {
  Check,
  CheckCircle2,
  Copy,
  FlaskConical,
  Loader2,
  ShieldAlert,
  Star,
  X,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { promoteTraceToEvalAction } from "@/app/actions";
import type { SpanDto, TraceRowDto } from "@/dal/traces";
import {
  formatConfidence,
  formatInt,
  formatLatency,
  formatMicrocents,
  formatTimestamp,
  getGuardrailLabel,
  getStatusBadgeStyle,
} from "@/lib/format";

interface InspectorProps {
  traceId: string | null;
  onClose: () => void;
  onToggleFlag: (traceId: string, field: "starred" | "reviewed", nextValue: boolean) => void;
  rollbackFlashTraceId: string | null;
  canAnnotate: boolean;
}

function getSpanKindStyle(kind: string): { barClass: string; badgeClass: string } {
  switch (kind) {
    case "llm":
      return {
        barClass: "bg-[var(--accent-brand)]",
        badgeClass: "bg-[var(--accent-brand-badge-bg)] text-[var(--accent-brand-text)]",
      };
    case "guardrail":
      return {
        barClass: "bg-[var(--status-pass)]",
        badgeClass: "bg-[var(--status-pass-badge-bg)] text-[var(--status-pass)]",
      };
    case "hitl":
      return {
        barClass: "bg-[var(--accent-spark)]",
        badgeClass: "bg-[var(--accent-spark-badge-bg)] text-[var(--accent-spark)]",
      };
    case "tool":
      return {
        barClass: "bg-[var(--status-edited)]",
        badgeClass: "bg-[var(--status-edited-badge-bg)] text-[var(--status-edited)]",
      };
    default:
      return {
        barClass: "bg-[var(--ink-secondary)]",
        badgeClass: "bg-[var(--bg-subtle)] text-[var(--ink-secondary)]",
      };
  }
}

function highlightRedactedTokens(text: string) {
  const parts = text.split(/(\[REDACTED_PII(?::[A-Z_]+)?\])/g);
  return parts.map((part, idx) =>
    part.startsWith("[REDACTED_PII") ? (
      <span
        key={idx}
        className="rounded bg-[var(--accent-spark-badge-bg)] px-1 py-0.5 font-mono text-[11px] font-medium text-[var(--accent-spark)]"
      >
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

function CopyJsonButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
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
      onClick={() => void handleCopy()}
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
          Copy JSON
        </span>
        <span
          className={copied ? "col-start-1 row-start-1 text-[var(--status-pass)]" : "invisible col-start-1 row-start-1"}
          aria-hidden={!copied}
        >
          Copied
        </span>
      </span>
    </button>
  );
}

function InspectorBody({
  traceId,
  onClose,
  onToggleFlag,
  rollbackFlashTraceId,
  canAnnotate,
}: InspectorProps & { traceId: string }) {
  const router = useRouter();
  const { shell } = useWorkspaceLive();
  const scope = workspaceCacheScope(shell.workspace);
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const [promotingEval, setPromotingEval] = useState(false);

  const { data, isLoading, isError, refetch } = useQuery<{
    trace: TraceRowDto;
    spans: SpanDto[];
  }>({
    queryKey: ["trace-spans", scope, traceId],
    queryFn: async ({ signal }) => {
      const res = await fetch(`/api/v1/traces/${encodeURIComponent(traceId)}/spans`, { signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as { trace: TraceRowDto; spans: SpanDto[] };
    },
    staleTime: 10_000,
  });

  const trace = data?.trace;
  const spanList = data?.spans ?? [];
  const outcomeSpan = spanList.find((span) => span.attributes.execution_result);
  const activeSpan = spanList.find((s) => s.id === selectedSpanId) ?? outcomeSpan ?? spanList[0] ?? null;
  const isSimulation = trace?.isFixtureBase || trace?.tags.some((tag) => ["demo_simulation", "example_simulation"].includes(tag)) || Boolean(outcomeSpan && (outcomeSpan.attributes.execution_result as { mode?: string }).mode === "sandbox_demo_simulation");

  const totalMs = Math.max(
    1,
    trace?.latencyMs ?? 1,
    ...spanList.map((s) => s.startOffsetMs + s.durationMs)
  );

  const isFlashingRollback = rollbackFlashTraceId === traceId;
  const statusBadge = trace ? getStatusBadgeStyle(trace.status) : null;
  const guardrailLabel = trace ? getGuardrailLabel(trace.guardrailHit) : null;
  const rawJsonString = activeSpan ? JSON.stringify(activeSpan, null, 2) : "{}";

  const piiReceipt = activeSpan?.attributes?._pii_receipt as
    | {
        total_redactions?: number;
        redacted_fields?: string[];
        detectors?: Record<string, number>;
      }
    | undefined;

  const handlePromoteEval = async () => {
    if (!trace || promotingEval) return;
    setPromotingEval(true);
    const res = await invokeAction(() => promoteTraceToEvalAction({ traceId: trace.id }));
    setPromotingEval(false);
    if (!res.ok) {
      toast.error("Unable to add trace to eval dataset", { description: res.error });
      return;
    }
    router.push(`/evals?case=${res.data.id}&trace=${trace.id}`);
    toast.success("Promoted trace to /evals dataset", {
      description: res.data.title,
    });
  };

  return (
    <div
      className={
        isFlashingRollback
          ? "flex h-full flex-col border-l-2 border-[var(--status-fail)] bg-[var(--bg-surface-solid)] transition-colors duration-150"
          : "flex h-full flex-col bg-[var(--bg-surface-solid)]"
      }
    >
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-whisper)] px-4 py-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
              {trace?.externalTraceId ?? "Loading trace…"}
            </h2>
            {statusBadge ? (
              <span className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${statusBadge.className}`}>
                {statusBadge.label}
              </span>
            ) : null}
            {isSimulation ? <span className="text-[12px] text-[var(--accent-spark)]">Demo simulation · no external execution</span> : null}
            {guardrailLabel ? (
              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent-spark)]">
                {guardrailLabel}
              </span>
            ) : null}
          </div>
          {trace ? (
            <p className="truncate text-[12px] text-[var(--ink-secondary)]">
              {trace.serviceName} · <span className="font-mono">{trace.model}</span> ·{" "}
              {formatTimestamp(trace.startedAt)}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close waterfall inspector"
          className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] [@media(hover:hover)]:hover:bg-[var(--bg-raised)] [@media(hover:hover)]:hover:text-[var(--ink-primary)] [@media(pointer:fine)]:h-8 [@media(pointer:fine)]:w-8"
        >
          <X className="h-4 w-4 shrink-0" aria-hidden="true" />
        </button>
      </div>

      {trace ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-[var(--bg-canvas)] px-4 py-2.5">
          <div className="flex items-center gap-3 font-mono text-[12px] tabular-telemetry">
            <span className="text-[var(--ink-primary)]">{formatLatency(trace.latencyMs)}</span>
            <span className="text-[var(--ink-secondary)]">
              {formatInt(trace.tokensIn + trace.tokensOut)} tok
            </span>
            <span className="text-[var(--accent-brand-text)]">
              {formatMicrocents(trace.costMicrocents)}
            </span>
            <span className="text-[var(--ink-secondary)]">
              {formatConfidence(trace.confidenceBps)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!canAnnotate}
              onClick={() => onToggleFlag(trace.id, "starred", !trace.starred)}
              aria-pressed={trace.starred}
              className={
                trace.starred
                  ? "inline-flex min-h-[36px] items-center gap-1.5 rounded border border-[rgba(242,153,74,0.35)] bg-[var(--accent-spark-badge-bg)] px-2.5 text-[12px] font-medium text-[var(--accent-spark)] active:scale-[0.97] disabled:opacity-50"
                  : "inline-flex min-h-[36px] items-center gap-1.5 rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--ink-secondary)] active:scale-[0.97] disabled:opacity-50 [@media(hover:hover)]:hover:text-[var(--ink-primary)]"
              }
            >
              <Star
                className={trace.starred ? "h-3.5 w-3.5 shrink-0 fill-current" : "h-3.5 w-3.5 shrink-0"}
                aria-hidden="true"
              />
              <span>{trace.starred ? "Starred" : "Star"}</span>
            </button>

            <button
              type="button"
              disabled={!canAnnotate}
              onClick={() => onToggleFlag(trace.id, "reviewed", !trace.reviewed)}
              aria-pressed={trace.reviewed}
              className={
                trace.reviewed
                  ? "inline-flex min-h-[36px] items-center gap-1.5 rounded border border-[rgba(52,211,153,0.35)] bg-[var(--status-pass-badge-bg)] px-2.5 text-[12px] font-medium text-[var(--status-pass)] active:scale-[0.97] disabled:opacity-50"
                  : "inline-flex min-h-[36px] items-center gap-1.5 rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--ink-secondary)] active:scale-[0.97] disabled:opacity-50 [@media(hover:hover)]:hover:text-[var(--ink-primary)]"
              }
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{trace.reviewed ? "Reviewed" : "Reviewed"}</span>
            </button>

            <button
              type="button"
              disabled={!canAnnotate || promotingEval}
              onClick={() => void handlePromoteEval()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded border border-[rgba(76,192,230,0.32)] bg-[var(--accent-brand-badge-bg)] px-2.5 text-[12px] font-medium text-[var(--accent-brand-text)] active:scale-[0.97] disabled:opacity-50"
            >
              <FlaskConical className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{promotingEval ? "Adding…" : "Add to evals"}</span>
            </button>
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-[var(--ink-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-brand-text)]" />
            <span>Loading execution spans…</span>
          </div>
        ) : isError ? (
          <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-4 text-center">
            <p className="text-[13px] text-[var(--status-fail)]">Failed to load span waterfall.</p>
            <button
              type="button"
              onClick={() => void refetch()}
              className="mt-3 min-h-[36px] rounded bg-[var(--bg-subtle)] px-3 text-[12px] text-[var(--ink-primary)]"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <section aria-label="Execution span waterfall">
              <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
                <span>Execution waterfall ({spanList.length} spans)</span>
                <span className="tabular-telemetry font-mono">0ms — {formatLatency(totalMs)}</span>
              </div>

              <ul className="space-y-1">
                {spanList.map((span, idx) => {
                  const isChild = span.parentSpanId !== null;
                  const isSelected = activeSpan?.id === span.id;
                  const kindStyle = getSpanKindStyle(span.kind);
                  const offsetPct = Math.min(96, (span.startOffsetMs / totalMs) * 100);
                  const widthRatio = Math.max(0.03, Math.min(1, span.durationMs / totalMs));

                  return (
                    <li key={span.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedSpanId(span.id)}
                        aria-pressed={isSelected}
                        className={
                          isSelected
                            ? "w-full rounded-md border border-[var(--border-hover)] bg-[var(--bg-raised)] px-2.5 py-2 text-left"
                            : "w-full rounded-md border border-transparent bg-[var(--bg-canvas)] px-2.5 py-2 text-left [@media(hover:hover)]:hover:bg-[var(--bg-subtle)]"
                        }
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span
                            className={
                              isChild
                                ? "flex min-w-0 items-center gap-1.5 pl-3"
                                : "flex min-w-0 items-center gap-1.5"
                            }
                          >
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${kindStyle.badgeClass}`}
                            >
                              {span.kind}
                            </span>
                            <span className="truncate font-mono text-[12px] text-[var(--ink-primary)]">
                              {span.name}
                            </span>
                          </span>
                          <span className="tabular-telemetry shrink-0 font-mono text-[11px] text-[var(--ink-secondary)]">
                            {formatLatency(span.durationMs)}
                          </span>
                        </span>

                        <span
                          className="relative mt-2 block h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
                          aria-hidden="true"
                        >
                          <m.span
                            initial={{ scaleX: 0 }}
                            animate={{ scaleX: widthRatio }}
                            transition={{
                              duration: 0.24,
                              delay: Math.min(idx * 0.018, 0.18),
                              ease: [0.22, 1, 0.36, 1],
                            }}
                            style={{
                              transform: `translate3d(${offsetPct}%, 0, 0)`,
                              transformOrigin: "left center",
                            }}
                            className={`absolute inset-y-0 left-0 block w-full rounded-full ${kindStyle.barClass}`}
                          />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>

            {activeSpan ? (
              <section aria-label="Selected span details" className="border-t border-[var(--border-whisper)] pt-3">
                <Tabs.Root defaultValue="payload">
                  <Tabs.List className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-1">
                    <Tabs.Tab
                      value="payload"
                      className="min-h-[36px] rounded-md px-2 text-[12px] font-medium text-[var(--ink-secondary)] data-[selected]:bg-[var(--bg-subtle)] data-[selected]:text-[var(--ink-primary)]"
                    >
                      Payload &amp; PII
                    </Tabs.Tab>
                    <Tabs.Tab
                      value="metrics"
                      className="min-h-[36px] rounded-md px-2 text-[12px] font-medium text-[var(--ink-secondary)] data-[selected]:bg-[var(--bg-subtle)] data-[selected]:text-[var(--ink-primary)]"
                    >
                      Metrics
                    </Tabs.Tab>
                    <Tabs.Tab
                      value="raw"
                      className="min-h-[36px] rounded-md px-2 text-[12px] font-medium text-[var(--ink-secondary)] data-[selected]:bg-[var(--bg-subtle)] data-[selected]:text-[var(--ink-primary)]"
                    >
                      Raw JSON
                    </Tabs.Tab>
                  </Tabs.List>

                  <Tabs.Panel value="payload" className="mt-3 space-y-2.5">
                    {piiReceipt && (piiReceipt.total_redactions ?? 0) > 0 ? (
                      <div className="space-y-2 rounded-lg border border-[rgba(242,153,74,0.28)] bg-[var(--bg-canvas)] p-3">
                        <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--accent-spark)]">
                          <span className="inline-flex items-center gap-1.5">
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>Inline PII redaction receipt (zero raw PII persisted)</span>
                          </span>
                          <span className="tabular-telemetry font-mono">
                            {piiReceipt.total_redactions} masked
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                          {Object.entries(piiReceipt.detectors ?? {})
                            .filter(([, count]) => count > 0)
                            .map(([det, count]) => (
                              <span
                                key={det}
                                className="rounded bg-[var(--accent-spark-badge-bg)] px-2 py-0.5 text-[var(--accent-spark)]"
                              >
                                {det}: {count}
                              </span>
                            ))}
                        </div>
                        {piiReceipt.redacted_fields && piiReceipt.redacted_fields.length > 0 ? (
                          <p className="font-mono text-[11px] text-[var(--ink-secondary)]">
                            Fields: {piiReceipt.redacted_fields.join(", ")}
                          </p>
                        ) : null}
                      </div>
                    ) : null}

                    <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-3">
                      <p className="mb-2 font-mono text-[11px] text-[var(--ink-muted)]">
                        Sanitized span attributes
                      </p>
                      <dl className="space-y-2">
                        {Object.entries(activeSpan.attributes)
                          .filter(([key]) => key !== "_pii_receipt")
                          .map(([key, val]) => {
                            const formattedVal =
                              typeof val === "string" ? val : JSON.stringify(val);
                            return (
                              <div key={key} className="grid grid-cols-[120px_1fr] gap-2 text-[12px]">
                                <dt className="truncate font-mono text-[var(--ink-muted)]">{key}</dt>
                                <dd className="break-all font-mono text-[var(--ink-primary)]">
                                  {highlightRedactedTokens(formattedVal)}
                                </dd>
                              </div>
                            );
                          })}
                        {Object.keys(activeSpan.attributes).length === 0 ? (
                          <p className="text-[12px] text-[var(--ink-muted)]">
                            No attributes recorded on this span.
                          </p>
                        ) : null}
                      </dl>
                    </div>
                  </Tabs.Panel>

                  <Tabs.Panel value="metrics" className="mt-3">
                    <div className="grid grid-cols-2 gap-2">
                      <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-3">
                        <p className="text-[11px] text-[var(--ink-muted)]">Start offset</p>
                        <p className="tabular-telemetry mt-1 font-mono text-[14px] font-semibold text-[var(--ink-primary)]">
                          +{formatLatency(activeSpan.startOffsetMs)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-3">
                        <p className="text-[11px] text-[var(--ink-muted)]">Duration</p>
                        <p className="tabular-telemetry mt-1 font-mono text-[14px] font-semibold text-[var(--ink-primary)]">
                          {formatLatency(activeSpan.durationMs)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-3">
                        <p className="text-[11px] text-[var(--ink-muted)]">Tokens (in / out)</p>
                        <p className="tabular-telemetry mt-1 font-mono text-[14px] font-semibold text-[var(--ink-primary)]">
                          {formatInt(activeSpan.tokensIn)} / {formatInt(activeSpan.tokensOut)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-3">
                        <p className="text-[11px] text-[var(--ink-muted)]">Span cost</p>
                        <p className="tabular-telemetry mt-1 font-mono text-[14px] font-semibold text-[var(--accent-brand-text)]">
                          {formatMicrocents(activeSpan.costMicrocents)}
                        </p>
                      </div>
                    </div>
                  </Tabs.Panel>

                  <Tabs.Panel value="raw" className="mt-3">
                    <div className="overflow-hidden rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)]">
                      <div className="flex items-center justify-between border-b border-[var(--border-whisper)] px-3 py-2">
                        <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                          {activeSpan.name}
                        </span>
                        <CopyJsonButton text={rawJsonString} />
                      </div>
                      <pre className="max-h-[280px] overflow-auto p-3 font-mono text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                        {rawJsonString}
                      </pre>
                    </div>
                  </Tabs.Panel>
                </Tabs.Root>
              </section>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

export function TraceWaterfallInspector(props: InspectorProps) {
  return (
    <Dialog.Root
      open={Boolean(props.traceId)}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-[rgba(5,11,15,0.82)]" />
        <Dialog.Popup
          aria-label="Trace waterfall inspector sheet"
          className="fixed inset-x-0 bottom-0 top-[48px] z-50 overflow-hidden rounded-t-xl border-t border-[var(--border-hover)] bg-[var(--bg-surface-solid)] overscroll-contain md:inset-y-0 md:left-auto md:right-0 md:w-[460px] md:rounded-none md:border-l md:border-t-0"
        >
          {props.traceId ? <InspectorBody {...props} traceId={props.traceId} /> : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
