import { Suspense } from "react";
import { AppShell } from "@/components/app-shell";
import { TracesLedger } from "@/components/traces-ledger";
import { requireWorkspaceOrBootstrap } from "@/dal/context";
import { loadWorkspaceShellData } from "@/dal/shell";
import { queryTracesPage, traceQuerySchema } from "@/dal/traces";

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

  const safeParsed = traceQuerySchema.safeParse({
    q: firstParam(sp, "q") ?? undefined,
    status: firstParam(sp, "status") ?? "all",
    service: firstParam(sp, "service") ?? "all",
    guardrail: firstParam(sp, "guardrail") ?? "all",
    env: firstParam(sp, "env") ?? "all",
    sort: firstParam(sp, "sort") ?? "started_at",
    dir: firstParam(sp, "dir") ?? "desc",
    limit: 100,
  });

  const filters = safeParsed.success
    ? safeParsed.data
    : traceQuerySchema.parse({ limit: 100 });

  const traceId = firstParam(sp, "trace") ?? null;

  const [shellData, initialPage] = await Promise.all([
    loadWorkspaceShellData(workspace),
    queryTracesPage(workspace, {
      ...filters,
      service: filters.service === "all" ? undefined : filters.service,
    }),
  ]);

  return (
    <AppShell initialShell={shellData}>
      <Suspense fallback={null}>
        <TracesLedger
          initialPage={initialPage}
          initialFilters={{
            q: filters.q ?? "",
            status: filters.status,
            service: filters.service ?? "all",
            guardrail: filters.guardrail,
            env: filters.env,
            sort: filters.sort,
            dir: filters.dir,
            traceId,
          }}
        />
      </Suspense>
    </AppShell>
  );
}