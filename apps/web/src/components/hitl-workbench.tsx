"use client";

import { invokeAction } from "@/lib/action-transport";
import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Pencil,
  Play,
  RotateCcw,
  ShieldAlert,
  TimerOff,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { decideHitlCheckpointAction } from "@/app/actions";
import {
  useWorkspaceLive,
  type AgentScenario,
} from "@/components/workspace-live-context";
import type { HitlCheckpointDto } from "@/dal/hitl";
import { getApprovalStatus, getMessageStatus, getSpendImpact, type ApprovalTone } from "@/lib/approval-view";
import {
  formatCents,
  formatConfidence,
  formatImpact,
  formatTimestamp,
  isTypingElement,
} from "@/lib/format";
import { useBreakpoint } from "@/lib/use-breakpoint";

function formatElapsedSeconds(createdIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - Date.parse(createdIso)) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) return `${mins}m ${String(secs).padStart(2, "0")}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

const TONE_STYLE: Record<ApprovalTone, { className: string; Icon: LucideIcon }> = {
  waiting: {
    className:
      "bg-[var(--accent-spark-badge-bg)] text-[var(--accent-spark)] border border-[rgba(242,153,74,0.32)]",
    Icon: Clock,
  },
  pass: {
    className:
      "bg-[var(--status-pass-badge-bg)] text-[var(--status-pass)] border border-[rgba(52,211,153,0.28)]",
    Icon: Check,
  },
  fail: {
    className:
      "bg-[var(--status-fail-badge-bg)] text-[var(--status-fail)] border border-[rgba(248,113,113,0.28)]",
    Icon: X,
  },
  neutral: {
    className:
      "bg-[var(--bg-subtle)] text-[var(--ink-secondary)] border border-[var(--border-whisper)]",
    Icon: TimerOff,
  },
};

function ApprovalStatusBadge({ checkpoint, compact = false }: { checkpoint: HitlCheckpointDto; compact?: boolean }) {
  const status = getApprovalStatus(checkpoint);
  const { className, Icon } = TONE_STYLE[status.tone];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono ${compact ? "text-[10px]" : "text-[11px]"} ${className}`}
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{status.label}</span>
    </span>
  );
}

function computeChangedKeys(
  base: Record<string, unknown>,
  edited: Record<string, unknown> | null
): Set<string> {
  const changed = new Set<string>();
  if (!edited) return changed;
  const keys = new Set([...Object.keys(base), ...Object.keys(edited)]);
  for (const key of keys) {
    if (JSON.stringify(base[key]) !== JSON.stringify(edited[key])) {
      changed.add(key);
    }
  }
  return changed;
}

function getOutcomeSentence(checkpoint: HitlCheckpointDto): string {
  if (checkpoint.state === "EXPIRED") return "Nobody decided in time. The worker must not run this request.";
  if (checkpoint.state === "REJECTED") return "Rejected. The worker must not run this request.";
  if (checkpoint.workerStatus === "succeeded") return "The worker reported success.";
  if (checkpoint.workerStatus === "failed") return "The worker reported a failure.";
  return "Approved. The worker has not reported a result yet.";
}

/** What happened to an SDK request after it left the pending list. */
function ExternalOutcome({ checkpoint }: { checkpoint: HitlCheckpointDto }) {
  const messageStatus = getMessageStatus(checkpoint);
  const linkClass =
    "inline-flex min-h-11 items-center gap-1.5 text-[13px] text-[var(--accent-brand-text)] underline";
  return (
    <section
      aria-label="Outcome"
      className="space-y-2 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ApprovalStatusBadge checkpoint={checkpoint} />
        {checkpoint.decidedByLabel ? (
          <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
            By {checkpoint.decidedByLabel}
          </span>
        ) : null}
      </div>
      <p className="text-[13px] text-[var(--ink-primary)]">{getOutcomeSentence(checkpoint)}</p>
      {checkpoint.decisionNote ? (
        <p className="text-[12px] text-[var(--ink-secondary)]">Note: {checkpoint.decisionNote}</p>
      ) : null}
      {messageStatus ? <p className="text-[12px] text-[var(--ink-secondary)]">{messageStatus}</p> : null}
      {checkpoint.workerTraceId ? (
        <Link href={`/?trace=${encodeURIComponent(checkpoint.workerTraceId)}`} className={linkClass}>
          <span>Open the worker&apos;s trace</span>
          <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </Link>
      ) : null}
    </section>
  );
}

interface DecisionPaneProps {
  checkpoint: HitlCheckpointDto;
  canDecide: boolean;
  spendThresholdCents: number;
  minConfidenceBps: number;
  actionMode: "idle" | "edit" | "reject";
  setActionMode: (mode: "idle" | "edit" | "reject") => void;
  editDraft: string;
  setEditDraft: (val: string) => void;
  rejectNote: string;
  setRejectNote: (val: string) => void;
  isSubmitting: boolean;
  rollbackFlash: boolean;
  onCommitDecision: (
    checkpoint: HitlCheckpointDto,
    decision: "approve" | "edit_approve" | "reject",
    editedPayload?: Record<string, unknown> | null,
    note?: string | null
  ) => void;
  onCloseMobile?: () => void;
}

function HitlDecisionPane({
  checkpoint,
  canDecide,
  spendThresholdCents,
  minConfidenceBps,
  actionMode,
  setActionMode,
  editDraft,
  setEditDraft,
  rejectNote,
  setRejectNote,
  isSubmitting,
  rollbackFlash,
  onCommitDecision,
  onCloseMobile,
}: DecisionPaneProps) {
  const isPending = checkpoint.state === "PENDING_APPROVAL";

  const parsedEdit = useMemo<
    { ok: true; value: Record<string, unknown> } | { ok: false; error: string }
  >(() => {
    try {
      const parsed: unknown = JSON.parse(editDraft);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, error: "Payload must be a valid JSON object." };
      }
      return { ok: true, value: parsed as Record<string, unknown> };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Invalid JSON syntax.",
      };
    }
  }, [editDraft]);

  const liveChangedKeys = useMemo(() => {
    if (actionMode === "edit" && parsedEdit.ok) {
      return computeChangedKeys(checkpoint.proposedPayload, parsedEdit.value);
    }
    return computeChangedKeys(checkpoint.proposedPayload, checkpoint.editedPayload);
  }, [actionMode, parsedEdit, checkpoint.proposedPayload, checkpoint.editedPayload]);

  const impact = getSpendImpact(
    checkpoint,
    isPending && actionMode === "edit" && parsedEdit.ok ? parsedEdit.value : null
  );
  // The workspace limits decide for the demo agent only, so an SDK request is not judged by them.
  const isSdk = checkpoint.sourceKind === "sdk";
  const exceedsSpend = !isSdk && impact.cents !== null && impact.cents > spendThresholdCents;
  const confidenceBps = checkpoint.confidenceBps;
  const belowConfidence = confidenceBps !== null && confidenceBps < minConfidenceBps;

  return (
    <div
      className={
        rollbackFlash
          ? "flex h-full flex-col border-l-2 border-[var(--status-fail)] bg-[var(--bg-surface-solid)] transition-colors duration-150"
          : "flex h-full flex-col bg-[var(--bg-surface-solid)]"
      }
    >
      <div className="flex shrink-0 flex-col-reverse gap-2 border-b border-[var(--border-whisper)] px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-mono text-[14px] font-semibold text-[var(--ink-primary)]">
              {checkpoint.toolName}
            </h2>
            <ApprovalStatusBadge checkpoint={checkpoint} />
            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
              {checkpoint.sourceKind === "sdk" ? "External SDK" : "Demo simulation"}
            </span>
            {checkpoint.irreversible ? (
              <span className="inline-flex items-center gap-1 rounded bg-[var(--status-fail-badge-bg)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--status-fail)]">
                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>Irreversible</span>
              </span>
            ) : null}
          </div>
          <p className="text-[12px] text-[var(--ink-secondary)]">
            Agent <span className="font-mono text-[var(--ink-primary)]">{checkpoint.agentName}</span> ·
            Checkpoint v{checkpoint.version} · {formatTimestamp(checkpoint.createdAt)}
          </p>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-1.5 sm:justify-end">
          <Link
            href={`/?trace=${encodeURIComponent(checkpoint.traceId)}`}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--accent-brand-text)] [@media(hover:hover)]:hover:border-[var(--border-hover)]"
          >
            <span>Inspect trace</span>
            <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </Link>
          {onCloseMobile ? (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close checkpoint inspector"
              className="inline-flex h-[44px] w-[44px] items-center justify-center rounded-md text-[var(--ink-secondary)]"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <div className="rounded-lg border border-[rgba(242,153,74,0.3)] bg-[var(--accent-spark-badge-bg)] p-3.5">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-spark)]" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-[12px] font-semibold text-[var(--accent-spark)]">
                {isSdk ? "Why the agent asks" : "Policy gate interception"}
              </p>
              <p className="text-[13px] leading-relaxed text-[var(--ink-primary)]">
                {checkpoint.riskReason}
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-3">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--ink-muted)]">Estimated spend impact</span>
              {isSdk ? null : (
                <span className="font-mono text-[var(--ink-secondary)]">
                  Policy cap {formatCents(spendThresholdCents)}
                </span>
              )}
            </div>
            <p
              className={
                exceedsSpend
                  ? "tabular-telemetry mt-1.5 font-mono text-[18px] font-semibold text-[var(--accent-spark)]"
                  : "tabular-telemetry mt-1.5 font-mono text-[18px] font-semibold text-[var(--ink-primary)]"
              }
            >
              {formatImpact(impact.cents)}
            </p>
            <p className="mt-1 min-h-4 text-[11px] text-[var(--ink-secondary)]">{impact.note}</p>
          </div>

          <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-3">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--ink-muted)]">Model confidence</span>
              {isSdk ? null : (
                <span className="font-mono text-[var(--ink-secondary)]">
                  Min {formatConfidence(minConfidenceBps)}
                </span>
              )}
            </div>
            <p
              className={
                confidenceBps === null || isSdk
                  ? "tabular-telemetry mt-1.5 font-mono text-[18px] font-semibold text-[var(--ink-primary)]"
                  : belowConfidence
                    ? "tabular-telemetry mt-1.5 font-mono text-[18px] font-semibold text-[var(--status-fail)]"
                    : "tabular-telemetry mt-1.5 font-mono text-[18px] font-semibold text-[var(--status-pass)]"
              }
            >
              {formatConfidence(confidenceBps)}
            </p>
            <div
              className={
                confidenceBps === null
                  ? "invisible mt-2 h-1.5 w-full"
                  : "mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
              }
              aria-hidden="true"
            >
              {confidenceBps === null ? null : (
                <div
                  className={
                    isSdk
                      ? "h-full origin-left rounded-full bg-[var(--ink-secondary)]"
                      : belowConfidence
                        ? "h-full origin-left rounded-full bg-[var(--status-fail)]"
                        : "h-full origin-left rounded-full bg-[var(--status-pass)]"
                  }
                  style={{ transform: `scaleX(${Math.max(0.04, confidenceBps / 10000)})` }}
                />
              )}
            </div>
          </div>
        </div>

        <section aria-label="Tool call payload" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {actionMode === "edit" ? "Edit JSON payload before approval" : "Proposed tool payload"}
            </h3>
            {liveChangedKeys.size > 0 ? (
              <span className="rounded bg-[var(--status-edited-badge-bg)] px-2 py-0.5 font-mono text-[11px] text-[var(--status-edited)]">
                {liveChangedKeys.size} modified {liveChangedKeys.size === 1 ? "key" : "keys"}
              </span>
            ) : null}
          </div>

          {actionMode === "edit" && isPending ? (
            <div className="space-y-2.5">
              <textarea
                aria-label="Edited JSON tool payload"
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                spellCheck={false}
                rows={9}
                className="w-full rounded-lg border border-[var(--status-edited)] bg-[var(--bg-canvas)] p-3 font-mono text-[16px] leading-relaxed text-[var(--ink-primary)] sm:text-[12px]"
              />
              {!parsedEdit.ok ? (
                <p role="alert" className="font-mono text-[12px] text-[var(--status-fail)]">
                  JSON error: {parsedEdit.error}
                </p>
              ) : liveChangedKeys.size > 0 ? (
                <div className="rounded-lg border border-[rgba(192,132,252,0.3)] bg-[var(--status-edited-badge-bg)] p-3">
                  <p className="mb-1.5 font-mono text-[11px] font-medium text-[var(--status-edited)]">
                    Payload diff preview
                  </p>
                  <ul className="space-y-1 font-mono text-[11px]">
                    {Array.from(liveChangedKeys).map((key) => (
                      <li key={key} className="break-all text-[var(--ink-primary)]">
                        <span className="text-[var(--status-edited)]">{key}:</span>{" "}
                        <span className="text-[var(--status-fail)] line-through">
                          {JSON.stringify(checkpoint.proposedPayload[key])}
                        </span>{" "}
                        →{" "}
                        <span className="text-[var(--status-pass)]">
                          {JSON.stringify(parsedEdit.value[key])}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setActionMode("idle")}
                  className="min-h-[44px] rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[13px] text-[var(--ink-secondary)] [@media(pointer:fine)]:min-h-9"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!parsedEdit.ok || isSubmitting || !canDecide}
                  onClick={() => {
                    if (!parsedEdit.ok) return;
                    onCommitDecision(
                      checkpoint,
                      "edit_approve",
                      parsedEdit.value,
                      `Edited ${liveChangedKeys.size} field(s) prior to execution.`
                    );
                  }}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-[var(--status-edited)] px-3.5 text-[13px] font-semibold text-[var(--accent-brand-ink)] disabled:opacity-50 [@media(pointer:fine)]:min-h-9"
                >
                  <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{checkpoint.sourceKind === "sdk" ? "Approve edited request" : "Approve edit & simulate outcome"}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-3">
              <dl className="space-y-1.5 font-mono text-[12px]">
                {Object.entries(checkpoint.editedPayload ?? checkpoint.proposedPayload).map(
                  ([key, val]) => {
                    const wasEdited = liveChangedKeys.has(key);
                    return (
                      <div
                        key={key}
                        className={
                          wasEdited
                            ? "grid grid-cols-[136px_1fr] gap-2 rounded bg-[var(--status-edited-badge-bg)] px-2 py-1"
                            : "grid grid-cols-[136px_1fr] gap-2 px-2 py-0.5"
                        }
                      >
                        <dt
                          className={
                            wasEdited
                              ? "truncate text-[var(--status-edited)]"
                              : "truncate text-[var(--ink-muted)]"
                          }
                        >
                          {key}
                        </dt>
                        <dd className="break-all text-[var(--ink-primary)]">
                          {typeof val === "string" ? val : JSON.stringify(val)}
                        </dd>
                      </div>
                    );
                  }
                )}
              </dl>
            </div>
          )}
        </section>

        {actionMode === "reject" && isPending ? (
          <section className="space-y-2.5 rounded-lg border border-[rgba(248,113,113,0.35)] bg-[var(--bg-canvas)] p-3.5">
            <label className="block space-y-1.5">
              <span className="text-[12px] font-medium text-[var(--status-fail)]">
                Rejection rationale for bounded agent retry
              </span>
              <input
                type="text"
                value={rejectNote}
                onChange={(e) => setRejectNote(e.target.value)}
                placeholder="Explain constraint for agent replan…"
                className="min-h-[44px] w-full rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-3 text-[16px] text-[var(--ink-primary)] sm:text-[13px]"
              />
            </label>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setActionMode("idle")}
                className="min-h-[44px] rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[13px] text-[var(--ink-secondary)] [@media(pointer:fine)]:min-h-9"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSubmitting || !canDecide}
                onClick={() =>
                  onCommitDecision(checkpoint, "reject", null, rejectNote.trim())
                }
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-[var(--status-fail)] px-3.5 text-[13px] font-semibold text-[var(--accent-brand-ink)] disabled:opacity-50 [@media(pointer:fine)]:min-h-9"
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{checkpoint.sourceKind === "sdk" ? "Reject request" : "Reject & simulate bounded retry"}</span>
              </button>
            </div>
          </section>
        ) : null}

        {checkpoint.executionResult ? (
          <section className="space-y-2 rounded-lg border border-[rgba(52,211,153,0.28)] bg-[var(--bg-canvas)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--status-pass)]">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{checkpoint.sourceKind === "demo" ? "Demo simulation outcome" : "Reported execution output"}</span>
              </span>
              {checkpoint.decidedByLabel ? (
                <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                  By {checkpoint.decidedByLabel}
                </span>
              ) : null}
            </div>
            {checkpoint.decisionNote ? (
              <p className="text-[12px] text-[var(--ink-secondary)]">
                Note: {checkpoint.decisionNote}
              </p>
            ) : null}
            <Link href={`/?trace=${checkpoint.traceId}`} className="inline-flex min-h-11 items-center text-[var(--accent-brand-text)] underline">Follow this outcome to its trace</Link>
            <pre className="overflow-x-auto rounded bg-[var(--bg-surface-solid)] p-2.5 font-mono text-[11px] text-[var(--ink-primary)]">
              {JSON.stringify(checkpoint.executionResult, null, 2)}
            </pre>
          </section>
        ) : null}

        {checkpoint.sourceKind === "sdk" && !isPending ? <ExternalOutcome checkpoint={checkpoint} /> : null}
      </div>

      {isPending && actionMode === "idle" ? (
        <div className="shrink-0 border-t border-[var(--border-whisper)] bg-[var(--bg-canvas)] px-4 py-3">
          {!canDecide ? (
            <p className="text-[12px] text-[var(--ink-muted)]">
              Viewer role is read-only. Ask an org admin to grant Approver permissions.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => onCommitDecision(checkpoint, "approve")}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md bg-[var(--status-pass)] px-3 text-[13px] font-semibold text-[var(--accent-brand-ink)] active:scale-[0.97] disabled:opacity-50"
              >
                <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Approve</span>
                <kbd className="hidden rounded bg-[rgba(5,11,15,0.2)] px-1 py-0.5 font-mono text-[10px] lg:inline-block">
                  Alt+A
                </kbd>
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setEditDraft(JSON.stringify(checkpoint.proposedPayload, null, 2));
                  setActionMode("edit");
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-[rgba(192,132,252,0.4)] bg-[var(--status-edited-badge-bg)] px-3 text-[13px] font-medium text-[var(--status-edited)] active:scale-[0.97] disabled:opacity-50"
              >
                <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Edit payload</span>
                <kbd className="hidden rounded bg-[rgba(5,11,15,0.35)] px-1 py-0.5 font-mono text-[10px] lg:inline-block">
                  Alt+E
                </kbd>
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setActionMode("reject")}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-[rgba(248,113,113,0.4)] bg-[var(--status-fail-badge-bg)] px-3 text-[13px] font-medium text-[var(--status-fail)] active:scale-[0.97] disabled:opacity-50"
              >
                <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{checkpoint.sourceKind === "sdk" ? "Reject request" : "Reject & simulate retry"}</span>
                <kbd className="hidden rounded bg-[rgba(5,11,15,0.35)] px-1 py-0.5 font-mono text-[10px] lg:inline-block">
                  Alt+X
                </kbd>
              </button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function HitlWorkbench() {
  const queryClient = useQueryClient();
  const tier = useBreakpoint();
  const isDesktop = tier === "desktop";
  const {
    checkpoints,
    setCheckpoints,
    policy,
    reconcile,
    shell,
    sseStatus,
    isRunningAgent,
    runDemoAgent,
  } = useWorkspaceLive();

  const canDecide =
    shell.workspace.kind === "sandbox" || shell.workspace.role !== "viewer";

  const searchParams = useSearchParams();
  const router = useRouter();
  const linkedId = searchParams.get("checkpoint");
  const [tab, setTab] = useState<"pending" | "history">("pending");
  const [selectedId, setSelectedId] = useState<string | null>(
    () => linkedId ?? checkpoints.find((c) => c.state === "PENDING_APPROVAL")?.id ?? checkpoints[0]?.id ?? null
  );
  const [mobileSheetOpen, setMobileSheetOpen] = useState(Boolean(linkedId));
  const [actionMode, setActionMode] = useState<"idle" | "edit" | "reject">("idle");
  const [editDraft, setEditDraft] = useState("{}");
  const [rejectNote, setRejectNote] = useState(
    "Exceeds $500 refund cap — retry with partial refund"
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [rollbackFlashId, setRollbackFlashId] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [clockMs, setClockMs] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") {
        setClockMs(Date.now());
      }
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const pendingItems = useMemo(
    () => checkpoints.filter((c) => c.state === "PENDING_APPROVAL"),
    [checkpoints]
  );
  const historyItems = useMemo(
    () => checkpoints.filter((c) => c.state !== "PENDING_APPROVAL"),
    [checkpoints]
  );

  const visibleList = tab === "pending" ? pendingItems : historyItems;

  const activeCheckpoint = useMemo(() => {
    const direct = checkpoints.find((c) => c.id === (linkedId ?? selectedId));
    if (direct) return direct;
    return visibleList[0] ?? checkpoints[0] ?? null;
  }, [checkpoints, linkedId, selectedId, visibleList]);

  const handleSelectCheckpoint = useCallback(
    (item: HitlCheckpointDto) => {
      setSelectedId(item.id);
      router.replace(`/hitl?checkpoint=${item.id}`, { scroll: false });
      setActionMode("idle");
      setEditDraft(JSON.stringify(item.proposedPayload, null, 2));
      if (!isDesktop) {
        setMobileSheetOpen(true);
      }
    },
    [isDesktop, router]
  );

  const handleCommitDecision = useCallback(
    async (
      target: HitlCheckpointDto,
      decision: "approve" | "edit_approve" | "reject",
      editedPayload?: Record<string, unknown> | null,
      note?: string | null
    ) => {
      if (!canDecide || isSubmitting) return;

      async function runAttempt(): Promise<void> {
        setIsSubmitting(true);
        setDecisionError(null);
        const snapshot = target;

        setCheckpoints((prev) =>
          prev.map((c) =>
            c.id === target.id
              ? {
                  ...c,
                  state:
                    decision === "reject"
                      ? "REJECTED"
                      : decision === "edit_approve"
                        ? "EDITED_APPROVED"
                        : "APPROVED",
                  editedPayload: editedPayload ?? c.editedPayload,
                  decisionNote: note ?? c.decisionNote,
                }
              : c
          )
        );

        const res = await invokeAction(() => decideHitlCheckpointAction({
          checkpointId: target.id,
          expectedVersion: target.version,
          decision,
          editedPayload: editedPayload ?? null,
          note: note ?? null,
        }));

        setIsSubmitting(false);

        if (!res.ok) {
          setDecisionError(res.code === "TRANSPORT_UNKNOWN" ? "The response was lost. Refreshing the recorded decision; your draft is preserved. Check the checkpoint state before retrying." : res.error);
          if (res.code === "TRANSPORT_UNKNOWN" || res.code === "CONFLICT" || res.code === "CHECKPOINT_EXPIRED") {
            toast.error(res.error);
            const refreshed = await reconcile();
            setDecisionError(refreshed ? "Saved checkpoint state refreshed. Review its current state before retrying; your draft is preserved." : "Saved state could not be refreshed. Your draft is preserved. Reload and check the checkpoint before retrying.");
            return;
          }
          setCheckpoints((prev) =>
            prev.map((c) => (c.id === snapshot.id ? snapshot : c))
          );
          setRollbackFlashId(snapshot.id);
          setTimeout(() => {
            setRollbackFlashId((curr) => (curr === snapshot.id ? null : curr));
          }, 320);

          toast.error("HITL decision rolled back", {
            description: res.error,
            action: {
              label: "Retry",
              onClick: () => {
                void runAttempt();
              },
            },
          });
          return;
        }

        setCheckpoints((prev) =>
          prev.map((c) => (c.id === res.data.checkpoint.id ? res.data.checkpoint : c))
        );
        setActionMode("idle");
        await queryClient.invalidateQueries({ queryKey: ["traces"] });

        toast.success(
          target.sourceKind === "sdk" ? "Decision saved" : decision === "reject"
            ? "Demo simulation: rejected and replanned"
            : decision === "edit_approve"
              ? "Demo simulation: edited payload approved"
              : "Demo simulation: approved",
          {
            description: res.data.resumedSpanId
              ? `Demo simulation appended span ${res.data.resumedSpanId.slice(0, 8)} to trace`
              : getOutcomeSentence(res.data.checkpoint),
          }
        );
      }

      await runAttempt();
    },
    [canDecide, isSubmitting, queryClient, setCheckpoints, reconcile]
  );

  // Modifier-chord decision shortcuts (WCAG 2.1.4 safe, macOS Option-safe via event.code):
  // J/K navigation (when not typing), Alt+A Approve, Alt+E Edit payload, Alt+X Reject & retry
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || isTypingElement(event.target) || actionMode !== "idle" || isSubmitting) return;

      if (
        event.altKey &&
        activeCheckpoint &&
        activeCheckpoint.state === "PENDING_APPROVAL" &&
        canDecide
      ) {
        if (event.code === "KeyA") {
          event.preventDefault();
          void handleCommitDecision(activeCheckpoint, "approve");
          return;
        }
        if (event.code === "KeyE") {
          event.preventDefault();
          setEditDraft(JSON.stringify(activeCheckpoint.proposedPayload, null, 2));
          setActionMode((m) => (m === "edit" ? "idle" : "edit"));
          return;
        }
        if (event.code === "KeyX") {
          event.preventDefault();
          setActionMode((m) => (m === "reject" ? "idle" : "reject"));
          return;
        }
      }

      if (event.altKey || !(event.target instanceof Element) || !event.target.closest('[aria-label="Approval inbox"]')) return;

      const key = event.key.toLowerCase();
      if (key === "j" && visibleList.length > 0) {
        event.preventDefault();
        const idx = visibleList.findIndex((c) => c.id === activeCheckpoint?.id);
        const nextItem = visibleList[Math.min(visibleList.length - 1, idx + 1)] ?? visibleList[0];
        if (nextItem) {
          handleSelectCheckpoint(nextItem);
        }
      } else if (key === "k" && visibleList.length > 0) {
        event.preventDefault();
        const idx = visibleList.findIndex((c) => c.id === activeCheckpoint?.id);
        const prevItem = visibleList[Math.max(0, idx - 1)] ?? visibleList[0];
        if (prevItem) {
          handleSelectCheckpoint(prevItem);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeCheckpoint, actionMode, isSubmitting, canDecide, handleCommitDecision, handleSelectCheckpoint, visibleList]);

  const dispatchScenario = async (scenario: AgentScenario) => {
    const res = await runDemoAgent(scenario);
    if (res.checkpointId) {
      setTab("pending");
      setSelectedId(res.checkpointId);
      router.replace(`/hitl?checkpoint=${res.checkpointId}`, { scroll: false });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-whisper)] bg-[var(--bg-canvas)] px-3 py-3 md:px-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-[clamp(1.25rem,1.5vw,1.5rem)] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              HITL approval queue
            </h1>
            <span className="inline-flex items-center gap-1.5 rounded border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
              <span
                className={
                  sseStatus === "live"
                    ? "h-1.5 w-1.5 rounded-full bg-[var(--status-pass)]"
                    : "h-1.5 w-1.5 rounded-full bg-[var(--accent-spark)]"
                }
                aria-hidden="true"
              />
              <span>{sseStatus === "live" ? "SSE live" : "Syncing"}</span>
            </span>
          </div>
          <p className="mt-0.5 text-[12px] text-[var(--ink-secondary)]">
            Review risky tool requests before approving them.{" "}
            <span className="hidden font-mono text-[var(--ink-muted)] lg:inline">
              J/K select · Alt+A approve · Alt+E edit JSON · Alt+X reject
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isRunningAgent || !canDecide}
            onClick={() => void dispatchScenario("refund_1420")}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--ink-primary)] disabled:opacity-50 [@media(hover:hover)]:hover:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-8"
          >
            <Play className="h-3.5 w-3.5 shrink-0 text-[var(--accent-spark)]" aria-hidden="true" />
            <span>Refund $1,420</span>
          </button>
          <button
            type="button"
            disabled={isRunningAgent || !canDecide}
            onClick={() => void dispatchScenario("sql_write_prod")}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--ink-primary)] disabled:opacity-50 [@media(hover:hover)]:hover:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-8"
          >
            <Play className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brand-text)]" aria-hidden="true" />
            <span>Prod SQL write</span>
          </button>
          <button
            type="button"
            disabled={isRunningAgent || !canDecide}
            onClick={() => void dispatchScenario("wire_payout_escalation")}
            className="hidden min-h-[44px] items-center gap-1.5 rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--ink-primary)] disabled:opacity-50 sm:inline-flex [@media(hover:hover)]:hover:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-8"
          >
            <Play className="h-3.5 w-3.5 shrink-0 text-[var(--status-edited)]" aria-hidden="true" />
            <span>Wire $2,850</span>
          </button>
        </div>
      </div>

      {isSubmitting ? <p role="status" className="shrink-0 px-4 py-2 text-[13px] text-[var(--ink-secondary)]">Saving decision. The recorded state is not yet confirmed.</p> : null}
      {decisionError ? <p role="alert" className="shrink-0 border-b border-[var(--border-whisper)] px-4 py-3 text-[13px] text-[var(--status-fail)]">{decisionError}</p> : null}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <section
          aria-label="Approval inbox"
          className="flex w-full flex-col border-r border-[var(--border-whisper)] bg-[var(--bg-canvas)] lg:w-[380px] lg:shrink-0"
        >
          <div className="grid shrink-0 grid-cols-2 gap-1 border-b border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-2">
            <button
              type="button"
              onClick={() => setTab("pending")}
              aria-pressed={tab === "pending"}
              className={
                tab === "pending"
                  ? "min-h-[40px] rounded-md bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
                  : "min-h-[40px] rounded-md px-3 text-[12px] text-[var(--ink-secondary)] [@media(hover:hover)]:hover:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              }
            >
              Pending ({pendingItems.length})
            </button>
            <button
              type="button"
              onClick={() => setTab("history")}
              aria-pressed={tab === "history"}
              className={
                tab === "history"
                  ? "min-h-[40px] rounded-md bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
                  : "min-h-[40px] rounded-md px-3 text-[12px] text-[var(--ink-secondary)] [@media(hover:hover)]:hover:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              }
            >
              History ({historyItems.length})
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {visibleList.length === 0 ? (
              <div className="px-4 py-12 text-center">
                <p className="text-[13px] font-medium text-[var(--ink-primary)]">
                  {tab === "pending"
                    ? "All HITL checkpoints cleared"
                    : "No historical decisions yet"}
                </p>
                <p className="mt-1 text-[12px] text-[var(--ink-secondary)]">
                  Trigger Refund $1,420 or press Alt+N to pause a live agent here.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[var(--border-whisper)]">
                {visibleList.map((item) => {
                  const isSelected = activeCheckpoint?.id === item.id;
                  const isPending = item.state === "PENDING_APPROVAL";
                  const impactCents = getSpendImpact(item).cents;

                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => handleSelectCheckpoint(item)}
                        aria-pressed={isSelected}
                        className={
                          isSelected
                            ? "relative flex w-full flex-col gap-1.5 border-l-2 border-[var(--accent-brand)] bg-[var(--bg-subtle)] px-3.5 py-3 text-left"
                            : isPending
                              ? "relative flex w-full flex-col gap-1.5 border-l-2 border-[var(--accent-spark)] bg-[var(--bg-canvas)] px-3.5 py-3 text-left [@media(hover:hover)]:hover:bg-[var(--bg-raised)]"
                              : "relative flex w-full flex-col gap-1.5 border-l-2 border-transparent bg-[var(--bg-canvas)] px-3.5 py-3 text-left [@media(hover:hover)]:hover:bg-[var(--bg-raised)]"
                        }
                      >
                        <span className="flex w-full items-center justify-between gap-2">
                          <span className="truncate font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                            {item.toolName}
                          </span>
                          <ApprovalStatusBadge checkpoint={item} compact />
                        </span>

                        <span className="line-clamp-2 text-[12px] text-[var(--ink-secondary)]">
                          {item.riskReason}
                        </span>

                        <span className="flex w-full items-center justify-between gap-2 pt-0.5 font-mono text-[11px] tabular-telemetry">
                          <span className="text-[var(--ink-secondary)]">
                            {item.agentName} ·{" "}
                            <span className="text-[var(--accent-spark)]">
                              {impactCents === null ? "Amount not given" : formatCents(impactCents)}
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1 text-[var(--ink-secondary)]">
                            <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>
                              {isPending
                                ? formatElapsedSeconds(item.createdAt, clockMs)
                                : formatTimestamp(item.decidedAt ?? item.updatedAt, clockMs)}
                            </span>
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        <section aria-label="Checkpoint decision workbench" className="hidden min-w-0 flex-1 lg:block">
          {activeCheckpoint ? (
            <HitlDecisionPane
              checkpoint={activeCheckpoint}
              canDecide={canDecide}
              spendThresholdCents={policy.hitlSpendThresholdCents}
              minConfidenceBps={policy.hitlMinConfidenceBps}
              actionMode={actionMode}
              setActionMode={setActionMode}
              editDraft={editDraft}
              setEditDraft={setEditDraft}
              rejectNote={rejectNote}
              setRejectNote={setRejectNote}
              isSubmitting={isSubmitting}
              rollbackFlash={rollbackFlashId === activeCheckpoint.id}
              onCommitDecision={(cp, d, edited, note) =>
                void handleCommitDecision(cp, d, edited, note)
              }
            />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-[13px] text-[var(--ink-muted)]">
              Select a checkpoint to review proposed tool arguments.
            </div>
          )}
        </section>
      </div>

      {!isDesktop ? (
        <Dialog.Root open={mobileSheetOpen && Boolean(activeCheckpoint)} onOpenChange={setMobileSheetOpen}>
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-[rgba(5,11,15,0.82)]" />
            <Dialog.Popup
              aria-label="HITL checkpoint details"
              className="fixed inset-x-0 bottom-0 top-[44px] z-50 overflow-hidden rounded-t-xl border-t border-[var(--border-hover)] bg-[var(--bg-surface-solid)] overscroll-contain md:inset-y-0 md:left-auto md:right-0 md:w-[500px] md:rounded-none md:border-l md:border-t-0"
            >
              {activeCheckpoint ? (
                <HitlDecisionPane
                  checkpoint={activeCheckpoint}
                  canDecide={canDecide}
                  spendThresholdCents={policy.hitlSpendThresholdCents}
                  minConfidenceBps={policy.hitlMinConfidenceBps}
                  actionMode={actionMode}
                  setActionMode={setActionMode}
                  editDraft={editDraft}
                  setEditDraft={setEditDraft}
                  rejectNote={rejectNote}
                  setRejectNote={setRejectNote}
                  isSubmitting={isSubmitting}
                  rollbackFlash={rollbackFlashId === activeCheckpoint.id}
                  onCommitDecision={(cp, d, edited, note) =>
                    void handleCommitDecision(cp, d, edited, note)
                  }
                  onCloseMobile={() => setMobileSheetOpen(false)}
                />
              ) : null}
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </div>
  );
}
