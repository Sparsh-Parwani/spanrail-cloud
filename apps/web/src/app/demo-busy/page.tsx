import type { Metadata } from "next";
import Link from "next/link";
import { sanitizeCallbackUrl } from "@/lib/permissions";

export const metadata: Metadata = {
  title: "Demo not ready",
  robots: { index: false, follow: false },
};

/** The server sends its own reset time in epoch seconds; anything else counts as unknown. */
function getWaitMinutes(until: string | undefined, nowMs: number): number | null {
  if (!until || !/^\d{1,12}$/.test(until)) return null;
  const minutes = Math.ceil((Number(until) * 1000 - nowMs) / 60_000);
  return minutes >= 1 && minutes <= 60 ? minutes : null;
}

export default async function DemoBusyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const first = (name: string) => [params[name]].flat()[0];
  const failed = first("reason") === "error";
  const minutes = getWaitMinutes(first("until"), new Date().getTime());
  const next = sanitizeCallbackUrl(first("next") ?? null, "/");

  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg-canvas)] px-4">
      <div className="w-full max-w-md rounded-xl border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-6">
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          {failed ? "The demo could not start" : "Too many new demos from your network"}
        </h1>
        <p className="mt-2 text-[14px] text-[var(--ink-secondary)]">
          {failed
            ? "Nothing was saved. Please try again."
            : minutes === null
              ? "Each network can start 10 demos an hour. Please try again later, or sign in."
              : `Each network can start 10 demos an hour. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}, or sign in.`}
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          {/* A plain link: this address starts a demo, so it must never be prefetched. */}
          <a
            href={`/api/sandbox/bootstrap?next=${encodeURIComponent(next)}`}
            className="inline-flex min-h-[44px] items-center rounded-md bg-[var(--accent-brand)] px-4 text-[13px] font-semibold text-[var(--accent-brand-ink)]"
          >
            Try again
          </a>
          <Link
            href="/sign-in"
            className="inline-flex min-h-[44px] items-center rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-4 text-[13px] font-medium text-[var(--ink-primary)]"
          >
            Sign in
          </Link>
        </div>
      </div>
    </main>
  );
}
