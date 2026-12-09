import Link from "next/link";

export default function NotFoundPage() {
  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg-canvas)] px-4">
      <div className="w-full max-w-md rounded-xl border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-6">
        <p className="font-mono text-[12px] text-[var(--accent-brand-text)]">404 · Not found</p>
        <h1 className="mt-1 text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          This telemetry route does not exist
        </h1>
        <p className="mt-2 text-[13px] text-[var(--ink-secondary)]">
          Verify the trace ID or return to the primary Spanrail Cloud workspace.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link
            href="/"
            className="inline-flex min-h-[44px] items-center rounded-md bg-[var(--accent-brand)] px-4 text-[13px] font-semibold text-[var(--accent-brand-ink)] [@media(pointer:fine)]:min-h-9"
          >
            Open traces ledger
          </Link>
          <Link
            href="/hitl"
            className="inline-flex min-h-[44px] items-center rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-4 text-[13px] font-medium text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-9"
          >
            HITL queue
          </Link>
        </div>
      </div>
    </main>
  );
}