import { Suspense } from "react";
import { AppShell } from "@/components/app-shell";
import { TracesLedger } from "@/components/traces-ledger";
import { requireWorkspaceOrBootstrap } from "@/dal/context";
import { loadWorkspaceShellData } from "@/dal/shell";
import { queryTracesPage } from "@/dal/traces";

export const dynamic = "force-dynamic";

type RawSearchParams = Record<string, string | string[] | undefined>;

function firstParam(params: RawSearchParams, key: string): string | undefined {
  const val = params[key];
  return Array.isArray(val) ? val[0] : val;
}

export default async function TracesHomePage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const workspace = await requireWorkspaceOrBootstrap("/");

  const q = firstParam(sp, "q") ?? "";
  const status = firstParam(sp, "status") ?? "all";
  const service = firstParam(sp, "service") ?? "all";
  const guardrail = firstParam(sp, "guardrail") ?? "all";
  const env = firstParam(sp, "env") ?? "all";
  const sort = firstParam(sp, "sort") ?? "started_at";
  const dir = firstParam(sp, "dir") ?? "desc";
  const traceId = firstParam(sp, "trace") ?? null;

  const [shellData, initialPage] = await Promise.all([
    loadWorkspaceShellData(workspace),
    queryTracesPage(workspace, {
      limit: 100,
      q: q || undefined,
      status: status as "all" | "ok" | "error" | "pending_approval" | "blocked" | "cached",
      service: service === "all" ? undefined : service,
      guardrail: guardrail as
        | "all"
        | "pii_redacted"
        | "loop_broken"
        | "spend_gate"
        | "semantic_cache"
        | "hitl_pause",
      env: env as "all" | "production" | "staging" | "sandbox",
      sort: sort as "started_at" | "latency_ms" | "cost_microcents",
      dir: dir as "desc" | "asc",
    }),
  ]);

  return (
    <AppShell initialShell={shellData}>
      <Suspense fallback={null}>
        <TracesLedger
          initialPage={initialPage}
          initialFilters={{ q, status, service, guardrail, env, sort, dir, traceId }}
        />
      </Suspense>
    </AppShell>
  );
}