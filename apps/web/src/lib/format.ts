const usdCompact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const usdPrecise = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});

const intFormatter = new Intl.NumberFormat("en-US");

const absDateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "UTC",
});

const relativeFormatter = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "narrow" });

export function formatInt(value: number): string {
  return intFormatter.format(Math.round(value));
}

export function formatMicrocents(microcents: number): string {
  // $0.01 = 10,000 microcents -> $1.00 = 1,000,000 microcents
  const dollars = microcents / 1_000_000;
  if (dollars === 0) return "$0.0000";
  if (dollars < 1) return usdPrecise.format(dollars);
  return usdCompact.format(dollars);
}

export function formatImpact(cents: number | null): string {
  return cents === null ? NOT_GIVEN : formatCents(cents);
}

export function formatCents(cents: number): string {
  return usdCompact.format(cents / 100);
}

export function formatLatency(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export const NOT_GIVEN = "Not given";

export function formatConfidence(bps: number | null): string {
  if (bps === null) return NOT_GIVEN;
  return `${(bps / 100).toFixed(1)}%`;
}

export function formatTimestamp(iso: string, nowMs?: number): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  if (nowMs === undefined) return `${absDateFormatter.format(new Date(ts))} UTC`;
  const diffSec = Math.round((ts - nowMs) / 1000);
  const absSec = Math.abs(diffSec);

  if (absSec < 60) return relativeFormatter.format(diffSec, "second");
  if (absSec < 3600) return relativeFormatter.format(Math.round(diffSec / 60), "minute");
  if (absSec < 86_400) return relativeFormatter.format(Math.round(diffSec / 3600), "hour");
  if (absSec < 7 * 86_400) return relativeFormatter.format(Math.round(diffSec / 86_400), "day");
  return absDateFormatter.format(new Date(ts));
}

export function getStatusBadgeStyle(status: string): {
  label: string;
  className: string;
} {
  switch (status) {
    case "ok":
      return {
        label: "OK",
        className:
          "bg-[var(--status-pass-badge-bg)] text-[var(--status-pass)] border border-[rgba(52,211,153,0.22)]",
      };
    case "pending_approval":
      return {
        label: "HITL pause",
        className:
          "bg-[var(--accent-spark-badge-bg)] text-[var(--accent-spark)] border border-[rgba(242,153,74,0.28)]",
      };
    case "error":
      return {
        label: "Error",
        className:
          "bg-[var(--status-fail-badge-bg)] text-[var(--status-fail)] border border-[rgba(248,113,113,0.25)]",
      };
    case "blocked":
      return {
        label: "Blocked",
        className:
          "bg-[var(--status-fail-badge-bg)] text-[var(--status-fail)] border border-[rgba(248,113,113,0.25)]",
      };
    case "cached":
      return {
        label: "Cached",
        className:
          "bg-[var(--accent-brand-badge-bg)] text-[var(--accent-brand-text)] border border-[rgba(76,192,230,0.24)]",
      };
    default:
      return {
        label: status,
        className:
          "bg-[var(--bg-subtle)] text-[var(--ink-secondary)] border border-[var(--border-whisper)]",
      };
  }
}

export function getGuardrailLabel(hit: string | null): string | null {
  switch (hit) {
    case "pii_redacted":
      return "PII redacted";
    case "loop_broken":
      return "Loop broken";
    case "spend_gate":
      return "Spend gate";
    case "semantic_cache":
      return "Exact prompt cache";
    case "hitl_pause":
      return "HITL gate";
    default:
      return null;
  }
}

export function isTypingElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}