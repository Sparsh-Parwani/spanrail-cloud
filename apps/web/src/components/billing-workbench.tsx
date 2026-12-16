"use client";

import { invokeAction } from "@/lib/action-transport";
import {
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import {
  createOrgCheckoutAction,
  replayIdempotencyWebhookTestAction,
} from "@/app/actions";
import { useWorkspaceLive } from "@/components/workspace-live-context";
import { authClient } from "@/lib/auth-client";
import { formatInt, formatTimestamp } from "@/lib/format";

export interface BillingSnapshotProp {
  mode: "org" | "sandbox";
  planSlug: string;
  subscriptionStatus: string;
  monthlyTraceLimit: number;
  tracesUsedPeriod: number;
  periodStart: string;
  periodEnd: string;
  webhookEvents: Array<{
    id: string;
    provider: string;
    webhookId: string;
    eventType: string;
    status: string;
    payloadHash: string;
    errorMessage: string | null;
    receivedAt: string;
    processedAt: string | null;
  }>;
}

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function BillingWorkbench({ snapshot }: { snapshot: BillingSnapshotProp }) {
  const router = useRouter();
  const { shell } = useWorkspaceLive();

  const isOrgAdmin =
    shell.workspace.kind === "org" &&
    (shell.workspace.role === "owner" || shell.workspace.role === "admin");

  const canReplay = shell.workspace.kind === "sandbox" || isOrgAdmin;

  const [isReplaying, setIsReplaying] = useState(false);
  const [checkoutSlug, setCheckoutSlug] = useState<string | null>(null);
  const [replayProof, setReplayProof] = useState<{
    webhookId: string;
    firstDelivery: string;
    secondDelivery: string;
    quotaDeltaTotal: number;
  } | null>(null);

  const usageRatio = Math.min(
    1,
    snapshot.monthlyTraceLimit > 0
      ? snapshot.tracesUsedPeriod / snapshot.monthlyTraceLimit
      : 0
  );

  const handleCheckout = async (slug: "pro" | "scale") => {
    if (!isOrgAdmin || shell.workspace.kind !== "org") return;
    setCheckoutSlug(slug);
    try {
      const res = await invokeAction(() => createOrgCheckoutAction({ slug }));
      if (!res.ok) {
        toast.error(res.error || "Polar sandbox checkout could not start.");
        return;
      }
      window.location.assign(res.data.checkoutUrl);
    } catch {
      toast.error("Unable to reach Polar sandbox checkout endpoint.");
    } finally {
      setCheckoutSlug(null);
    }
  };

  const handlePortal = async () => {
    if (!isOrgAdmin) return;
    setCheckoutSlug("portal");
    try {
      const res = await authClient.customer.portal();
      if (res.error) {
        toast.error(res.error.message || "Polar customer portal unavailable for this org.");
      }
    } catch {
      toast.error("Unable to open Polar customer portal.");
    } finally {
      setCheckoutSlug(null);
    }
  };

  const handleReplayTest = async () => {
    if (!canReplay || isReplaying) return;
    setIsReplaying(true);
    const res = await invokeAction(() => replayIdempotencyWebhookTestAction());
    setIsReplaying(false);

    if (!res.ok) {
      toast.error("Idempotency replay test failed", { description: res.error });
      return;
    }

    setReplayProof(res.data);
    toast.success("Duplicate webhook delivery deduplicated", {
      description: `Delivery #1: ${res.data.firstDelivery} · Delivery #2: ${res.data.secondDelivery}`,
    });
    router.refresh();
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] p-3 md:p-5">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-whisper)] pb-3">
          <div>
            <h1 className="text-[clamp(1.25rem,1.5vw,1.5rem)] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              Metered billing
            </h1>
            <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
              Atomic Postgres trace quota enforcement paired with Polar.sh sandbox subscriptions and transactional webhook idempotency.
            </p>
          </div>

          {isOrgAdmin ? (
            <button
              type="button"
              disabled={checkoutSlug !== null}
              onClick={() => void handlePortal()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-3.5 text-[13px] font-medium text-[var(--ink-primary)] disabled:opacity-50 [@media(pointer:fine)]:min-h-9"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Polar customer portal</span>
            </button>
          ) : null}
        </div>

        <section className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <CreditCard className="h-4 w-4 shrink-0 text-[var(--accent-brand-text)]" aria-hidden="true" />
              <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                {snapshot.mode === "sandbox"
                  ? "Ephemeral sandbox write quota"
                  : `Current plan: ${snapshot.planSlug.toUpperCase()}`}
              </h2>
              <span className="rounded bg-[var(--status-pass-badge-bg)] px-2 py-0.5 font-mono text-[11px] text-[var(--status-pass)]">
                {snapshot.subscriptionStatus}
              </span>
            </div>
            <p className="font-mono text-[12px] text-[var(--ink-secondary)]">
              {dateFormatter.format(new Date(snapshot.periodStart))} —{" "}
              {dateFormatter.format(new Date(snapshot.periodEnd))}
            </p>
          </div>

          <div className="mt-4 flex flex-wrap items-baseline justify-between gap-2">
            <p className="tabular-telemetry font-mono text-[22px] font-semibold text-[var(--ink-primary)]">
              {formatInt(snapshot.tracesUsedPeriod)}{" "}
              <span className="text-[13px] font-normal text-[var(--ink-secondary)]">
                / {formatInt(snapshot.monthlyTraceLimit)}{" "}
                {snapshot.mode === "sandbox" ? "writes" : "traces"}
              </span>
            </p>
            <span className="tabular-telemetry font-mono text-[12px] text-[var(--accent-brand-text)]">
              {(usageRatio * 100).toFixed(1)}% consumed
            </span>
          </div>

          <div
            className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
            aria-hidden="true"
          >
            <div
              className="h-full origin-left rounded-full bg-[var(--accent-brand)] transition-transform duration-200"
              style={{ transform: `scaleX(${Math.max(0.015, usageRatio)})` }}
            />
          </div>
        </section>

        <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col justify-between rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[15px] font-semibold text-[var(--ink-primary)]">Pro</h3>
                <span className="font-mono text-[13px] text-[var(--accent-brand-text)]">
                  250,000 traces / mo
                </span>
              </div>
              <p className="text-[13px] text-[var(--ink-secondary)]">
                Organization API keys (`sr_live_*`), RBAC roles, server-verified Polar.sh checkout, and metered usage ingestion.
              </p>
            </div>
            <div className="mt-4">
              {isOrgAdmin ? (
                <button
                  type="button"
                  disabled={checkoutSlug !== null}
                  onClick={() => void handleCheckout("pro")}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md bg-[var(--accent-brand)] px-4 text-[13px] font-semibold text-[var(--accent-brand-ink)] disabled:opacity-50 [@media(hover:hover)]:hover:bg-[var(--accent-brand-hover)] [@media(pointer:fine)]:min-h-9"
                >
                  {checkoutSlug === "pro" ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : null}
                  <span>Upgrade org to Pro (Polar sandbox)</span>
                </button>
              ) : (
                <Link
                  href="/sign-in"
                  className="inline-flex min-h-[44px] w-full items-center justify-center rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-4 text-[13px] font-medium text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-9"
                >
                  {shell.workspace.kind === "sandbox"
                    ? "Sign in to upgrade via Polar.sh"
                    : "Admin role required to change plan"}
                </Link>
              )}
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[15px] font-semibold text-[var(--ink-primary)]">Scale</h3>
                <span className="font-mono text-[13px] text-[var(--accent-brand-text)]">
                  1,000,000 traces / mo
                </span>
              </div>
              <p className="text-[13px] text-[var(--ink-secondary)]">
                High-throughput multi-agent fleets with strict Postgres idempotency guarantees and automatic monthly quota rollover.
              </p>
            </div>
            <div className="mt-4">
              {isOrgAdmin ? (
                <button
                  type="button"
                  disabled={checkoutSlug !== null}
                  onClick={() => void handleCheckout("scale")}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-4 text-[13px] font-medium text-[var(--ink-primary)] disabled:opacity-50 [@media(hover:hover)]:hover:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  {checkoutSlug === "scale" ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : null}
                  <span>Upgrade org to Scale (Polar sandbox)</span>
                </button>
              ) : (
                <Link
                  href="/sign-in"
                  className="inline-flex min-h-[44px] w-full items-center justify-center rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-4 text-[13px] font-medium text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-9"
                >
                  {shell.workspace.kind === "sandbox"
                    ? "Sign in to upgrade via Polar.sh"
                    : "Admin role required to change plan"}
                </Link>
              )}
            </div>
          </div>
        </section>

        <section className="space-y-4 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--status-pass)]" aria-hidden="true" />
                <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                  Webhook idempotency audit ledger
                </h2>
              </div>
              <p className="mt-0.5 text-[12px] text-[var(--ink-secondary)]">
                Replays an identical `webhook_id` twice through the production `ON CONFLICT (webhook_id) DO NOTHING` Postgres transaction.
              </p>
            </div>

            <button
              type="button"
              disabled={!canReplay || isReplaying}
              onClick={() => void handleReplayTest()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-[rgba(52,211,153,0.38)] bg-[var(--status-pass-badge-bg)] px-3.5 text-[13px] font-medium text-[var(--status-pass)] active:scale-[0.97] disabled:opacity-50 [@media(pointer:fine)]:min-h-9"
            >
              {isReplaying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>Replay duplicate webhook</span>
            </button>
          </div>

          {replayProof ? (
            <div
              role="status"
              className="flex flex-wrap items-center gap-3 rounded-lg border border-[rgba(52,211,153,0.3)] bg-[var(--bg-canvas)] p-3 font-mono text-[12px]"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--status-pass)]" aria-hidden="true" />
              <span className="text-[var(--ink-primary)]">{replayProof.webhookId}</span>
              <span className="rounded bg-[var(--status-pass-badge-bg)] px-2 py-0.5 text-[var(--status-pass)]">
                #1: {replayProof.firstDelivery}
              </span>
              <span className="rounded bg-[var(--accent-brand-badge-bg)] px-2 py-0.5 text-[var(--accent-brand-text)]">
                #2: {replayProof.secondDelivery}
              </span>
              <span className="text-[var(--ink-secondary)]">
                Duplicate quota delta: {replayProof.quotaDeltaTotal}
              </span>
            </div>
          ) : null}

          {snapshot.webhookEvents.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-[var(--ink-muted)]">
              No webhook events logged yet. Click Replay duplicate webhook above to persist a live idempotency record.
            </p>
          ) : (
            <div className="space-y-2">
              {snapshot.webhookEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="flex flex-col justify-between gap-2 rounded-md border border-[var(--border-whisper)] bg-[var(--bg-canvas)] px-3 py-2.5 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="truncate font-mono text-[12px] font-medium text-[var(--ink-primary)]">
                      {ev.webhookId}
                    </p>
                    <p className="truncate font-mono text-[11px] text-[var(--ink-secondary)]">
                      {ev.eventType} · sha256:{ev.payloadHash.slice(0, 12)}…
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
                    <span
                      className={
                        ev.status === "processed"
                          ? "rounded bg-[var(--status-pass-badge-bg)] px-2 py-0.5 text-[var(--status-pass)]"
                          : ev.status === "failed"
                            ? "rounded bg-[var(--status-fail-badge-bg)] px-2 py-0.5 text-[var(--status-fail)]"
                            : "rounded bg-[var(--bg-subtle)] px-2 py-0.5 text-[var(--ink-secondary)]"
                      }
                    >
                      {ev.status}
                    </span>
                    <span className="text-[var(--ink-secondary)]">
                      {formatTimestamp(ev.receivedAt)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}