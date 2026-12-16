"use client";

import Link from "next/link";
import { useWorkspaceLive } from "@/components/workspace-live-context";

export function RefundStory() {
  const { checkpoints, runDemoAgent, isRunningAgent } = useWorkspaceLive();
  const refund = checkpoints.find((item) => item.sourceKind === "demo" && item.toolName === "issue_refund");
  return (
    <section aria-label="Guided refund demo" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-hover)] bg-[var(--bg-surface-solid)] p-4">
      <div className="max-w-xl">
        <h2 className="text-[16px] font-semibold text-[var(--ink-primary)]">An agent requested a $1,420 refund. Your policy paused it.</h2>
        <p className="mt-1 text-[13px] text-[var(--ink-secondary)]">Review the proposed amount, edit the payload, then follow the outcome into its trace and a regression case. Demo simulation · no money moves.</p>
      </div>
      {refund ? <Link href={`/hitl?checkpoint=${refund.id}`} className="inline-flex min-h-11 items-center rounded-md bg-[var(--accent-brand)] px-4 text-[13px] font-semibold text-[var(--accent-brand-ink)]">{refund.state === "PENDING_APPROVAL" ? "Review this refund" : "Continue to refund outcome"}</Link> : <button type="button" disabled={isRunningAgent} onClick={() => void runDemoAgent("refund_1420")} className="min-h-11 rounded-md bg-[var(--accent-brand)] px-4 text-[13px] font-semibold text-[var(--accent-brand-ink)] disabled:opacity-50">{isRunningAgent ? "Preparing demo…" : "Start refund demo"}</button>}
      <details className="max-h-[24dvh] w-full overflow-y-auto text-[12px] text-[var(--ink-secondary)]">
        <summary className="min-h-11 cursor-pointer py-3">Engineering behind the demo</summary>
        <p>Sparsh Parwani built Spanrail to connect agent telemetry with review of risky tool calls. The demo uses isolated visitor data and immutable shared examples. PostgreSQL enforces decision versions, deadlines and quotas. Indexed polling keeps deployment simple; concurrent streams are capped per server instance. Provider evaluations require provider completion; simulation illustrates the workflow.</p>
        <p className="mt-2">Captured query plans describe the workloads in <a className="underline" href="https://github.com/Sparsh-Parwani/spanrail-cloud/blob/main/docs/QUERY_PLANS.md">the repository evidence</a>. They do not guarantee a query plan for every workload.</p>
      </details>
    </section>
  );
}
