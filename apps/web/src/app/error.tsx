"use client";

import Link from "next/link";
import { useEffect } from "react";

export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[spanrail/error-boundary]", error.digest ?? error.message);
  }, [error]);

  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg-canvas)] px-4">
      <div className="w-full max-w-md rounded-xl border border-[var(--border-hover)] bg-[var(--bg-surface-solid)] p-6">
        <p className="font-mono text-[11px] text-[var(--status-fail)]">Runtime boundary</p>
        <h1 className="mt-1 text-[18px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          Something interrupted this workspace view
        </h1>
        <p className="mt-2 text-[13px] text-[var(--ink-secondary)]">
          Your persisted traces and HITL checkpoints in Postgres are unaffected. Retry the view or return to the ledger.
        </p>
        {error.digest ? (
          <p className="mt-3 rounded bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--ink-muted)]">
            Error digest: {error.digest}
          </p>
        ) : null}
        <div className="mt-5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={reset}
            className="min-h-[44px] rounded-md bg-[var(--accent-brand)] px-4 text-[13px] font-semibold text-[var(--accent-brand-ink)] [@media(pointer:fine)]:min-h-9"
          >
            Try again
          </button>
          <Link
            href="/"
            className="inline-flex min-h-[44px] items-center rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-4 text-[13px] font-medium text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-9"
          >
            Return to traces
          </Link>
        </div>
      </div>
    </main>
  );
}