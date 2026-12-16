"use client";

import { invokeAction } from "@/lib/action-transport";
import { Dialog } from "@base-ui/react/dialog";
import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import {
  createColumnHelper,
  getCoreRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowUp,
  CheckCircle2,
  Loader2,
  Search,
  SlidersHorizontal,
  Star,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { toggleTraceFlagAction } from "@/app/actions";
import { RefundStory } from "@/components/refund-story";
import { TraceWaterfallInspector } from "@/components/trace-waterfall-inspector";
import { useWorkspaceLive } from "@/components/workspace-live-context";
import type { TraceRowDto, TracesPageDto } from "@/dal/traces";
import {
  formatInt,
  formatLatency,
  formatMicrocents,
  formatTimestamp,
  getGuardrailLabel,
  getStatusBadgeStyle,
  isTypingElement,
} from "@/lib/format";
import { workspaceCacheScope } from "@/lib/workspace-cache";
import { useBreakpoint } from "@/lib/use-breakpoint";

interface InitialFilterState {
  q: string;
  status: string;
  service: string;
  guardrail: string;
  env: string;
  sort: string;
  dir: string;
  traceId: string | null;
}

const STATUS_PILLS = [
  { value: "all", label: "All" },
  { value: "pending_approval", label: "HITL pause" },
  { value: "error", label: "Error" },
  { value: "blocked", label: "Blocked" },
  { value: "cached", label: "Cached" },
  { value: "ok", label: "OK" },
] as const;

const SERVICE_OPTIONS = [
  { value: "all", label: "All services" },
  { value: "refund-agent", label: "refund-agent" },
  { value: "sql-analyst", label: "sql-analyst" },
  { value: "claims-router", label: "claims-router" },
  { value: "doc-triage", label: "doc-triage" },
] as const;

const GUARDRAIL_OPTIONS = [
  { value: "all", label: "All guardrails" },
  { value: "pii_redacted", label: "PII redacted" },
  { value: "hitl_pause", label: "HITL pause" },
  { value: "semantic_cache", label: "Exact prompt cache" },
  { value: "loop_broken", label: "Loop broken" },
  { value: "spend_gate", label: "Spend gate" },
] as const;

const ENV_OPTIONS = [
  { value: "all", label: "All envs" },
  { value: "production", label: "Production" },
  { value: "staging", label: "Staging" },
  { value: "sandbox", label: "Sandbox" },
] as const;

const columnHelper = createColumnHelper<TraceRowDto>();

export function TracesLedger({
  initialPage,
  initialFilters,
}: {
  initialPage: TracesPageDto;
  initialFilters: InitialFilterState;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const tier = useBreakpoint();
  const { pendingCount, shell } = useWorkspaceLive();

  const scope = workspaceCacheScope(shell.workspace);

  const canAnnotate =
    shell.workspace.kind === "sandbox" || shell.workspace.role !== "viewer";

  const activeStatus = searchParams.get("status") ?? "all";
  const activeService = searchParams.get("service") ?? "all";
  const activeGuardrail = searchParams.get("guardrail") ?? "all";
  const activeEnv = searchParams.get("env") ?? "all";
  const activeSort = searchParams.get("sort") ?? "started_at";
  const activeDir = searchParams.get("dir") ?? "desc";
  const activeQuery = searchParams.get("q") ?? "";
  const selectedTraceId = searchParams.get("trace");

  const [searchDraft, setSearchDraft] = useState(activeQuery);
  const [syncedQuery, setSyncedQuery] = useState(activeQuery);
  if (syncedQuery !== activeQuery) {
    setSyncedQuery(activeQuery);
    setSearchDraft(activeQuery);
  }
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [activeRowIndex, setActiveRowIndex] = useState(0);
  const [showJumpTop, setShowJumpTop] = useState(false);
  const [rollbackFlashTraceId, setRollbackFlashTraceId] = useState<string | null>(null);

  const scrollParentRef = useRef<HTMLDivElement | null>(null);

  const updateUrlParams = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, val] of Object.entries(patch)) {
        if (val === null || val === "" || val === "all") {
          next.delete(key);
        } else {
          next.set(key, val);
        }
      }
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  const searchDirtyRef = useRef(false);
  useEffect(() => {
    if (!searchDirtyRef.current) return;
    const handle = setTimeout(() => {
      searchDirtyRef.current = false;
      updateUrlParams({ q: searchDraft.trim() || null });
    }, 200);
    return () => clearTimeout(handle);
  }, [searchDraft, updateUrlParams]);

  const filtersMatchInitial =
    activeQuery === initialFilters.q &&
    activeStatus === initialFilters.status &&
    activeService === initialFilters.service &&
    activeGuardrail === initialFilters.guardrail &&
    activeEnv === initialFilters.env &&
    activeSort === initialFilters.sort &&
    activeDir === initialFilters.dir;

  const queryKey = useMemo(
    () => [
      "traces",
      scope,
      {
        q: activeQuery,
        status: activeStatus,
        service: activeService,
        guardrail: activeGuardrail,
        env: activeEnv,
        sort: activeSort,
        dir: activeDir,
      },
    ],
    [scope, activeQuery, activeStatus, activeService, activeGuardrail, activeEnv, activeSort, activeDir]
  );

  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetching, isPending, isError, isFetchNextPageError, refetch,
  } = useInfiniteQuery<
    TracesPageDto,
    Error,
    InfiniteData<TracesPageDto>,
    typeof queryKey,
    string | undefined
  >({
    queryKey,
    initialPageParam: undefined,
    initialData: filtersMatchInitial
      ? { pages: [initialPage], pageParams: [undefined] }
      : undefined,
    queryFn: async ({ pageParam, signal }) => {
      const sp = new URLSearchParams();
      sp.set("limit", "100");
      if (pageParam) sp.set("cursor", pageParam);
      if (activeQuery) sp.set("q", activeQuery);
      if (activeStatus !== "all") sp.set("status", activeStatus);
      if (activeService !== "all") sp.set("service", activeService);
      if (activeGuardrail !== "all") sp.set("guardrail", activeGuardrail);
      if (activeEnv !== "all") sp.set("env", activeEnv);
      if (activeSort !== "started_at") sp.set("sort", activeSort);
      if (activeDir !== "desc") sp.set("dir", activeDir);

      const res = await fetch(`/api/v1/traces?${sp.toString()}`, { signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as TracesPageDto;
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const rows = useMemo(
    () => data?.pages.flatMap((page) => page.items) ?? [],
    [data]
  );

  const firstPage = data?.pages[0] ?? initialPage;
  const totalEstimate = firstPage.totalEstimate;
  const summary = firstPage.summary;

  const columns = useMemo(
    () => [
      columnHelper.accessor("externalTraceId", { header: "Trace ID" }),
      columnHelper.accessor("serviceName", { header: "Service" }),
      columnHelper.accessor("model", { header: "Model" }),
      columnHelper.accessor("status", { header: "Status" }),
      columnHelper.accessor("guardrailHit", { header: "Guardrail" }),
      columnHelper.accessor("latencyMs", { header: "Latency" }),
      columnHelper.accessor("tokensIn", { header: "Tokens" }),
      columnHelper.accessor("costMicrocents", { header: "Cost" }),
      columnHelper.accessor("startedAt", { header: "Started" }),
    ],
    []
  );

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => row.id,
  });

  const tableRows = table.getRowModel().rows;
  const rowHeight = tier === "phone" ? 76 : tier === "tablet" ? 48 : 44;

  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  useEffect(() => {
    const lastVisible = virtualItems[virtualItems.length - 1];
    if (!lastVisible) return;

    setShowJumpTop(lastVisible.index > 24);

    if (
      lastVisible.index >= tableRows.length - 20 &&
      hasNextPage &&
      !isFetchingNextPage
    ) {
      void fetchNextPage();
    }
  }, [virtualItems, tableRows.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const handleToggleFlag = useCallback(
    async (traceId: string, field: "starred" | "reviewed", nextValue: boolean) => {
      if (!canAnnotate) {
        toast.error("Viewer role is read-only.");
        return;
      }

      async function runAttempt(): Promise<void> {
        const previousLedger = queryClient.getQueriesData<InfiniteData<TracesPageDto>>({
          queryKey: ["traces", scope],
        });
        const previousInspector = queryClient.getQueryData<{
          trace: TraceRowDto;
          spans: unknown[];
        }>(["trace-spans", scope, traceId]);

        queryClient.setQueriesData<InfiniteData<TracesPageDto>>(
          { queryKey: ["traces", scope] },
          (old) => {
            if (!old) return old;
            return {
              ...old,
              pages: old.pages.map((p) => ({
                ...p,
                items: p.items.map((item) =>
                  item.id === traceId ? { ...item, [field]: nextValue } : item
                ),
              })),
            };
          }
        );

        queryClient.setQueryData<{ trace: TraceRowDto; spans: unknown[] }>(
          ["trace-spans", scope, traceId],
          (old) => (old ? { ...old, trace: { ...old.trace, [field]: nextValue } } : old)
        );

        const res = await invokeAction(() => toggleTraceFlagAction({ traceId, field, value: nextValue }));

        if (!res.ok) {
          if (res.code === "TRANSPORT_UNKNOWN") {
            await queryClient.invalidateQueries({ queryKey: ["traces", scope] });
            await queryClient.invalidateQueries({ queryKey: ["trace-spans", scope, traceId] });
            toast.error(res.error);
            return;
          }
          for (const [key, snapshot] of previousLedger) {
            queryClient.setQueryData(key, snapshot);
          }
          if (previousInspector) {
            queryClient.setQueryData(["trace-spans", scope, traceId], previousInspector);
          }

          setRollbackFlashTraceId(traceId);
          setTimeout(() => {
            setRollbackFlashTraceId((curr) => (curr === traceId ? null : curr));
          }, 320);

          toast.error("Trace update rolled back", {
            description: res.error,
            action: {
              label: "Retry",
              onClick: () => {
                void runAttempt();
              },
            },
          });
        }
      }

      await runAttempt();
    },
    [canAnnotate, queryClient, scope]
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (!(event.target instanceof HTMLElement) || !scrollParentRef.current?.contains(event.target)) return;
      if (event.target.closest("a,button,input,textarea,select,[role=button],[role=switch]")) return;
      if (isTypingElement(event.target)) return;
      if (tableRows.length === 0) return;

      const lower = event.key.toLowerCase();
      if (lower === "j") {
        event.preventDefault();
        setActiveRowIndex((prev) => {
          const next = Math.min(tableRows.length - 1, prev + 1);
          rowVirtualizer.scrollToIndex(next, { align: "auto" });
          return next;
        });
      } else if (lower === "k") {
        event.preventDefault();
        setActiveRowIndex((prev) => {
          const next = Math.max(0, prev - 1);
          rowVirtualizer.scrollToIndex(next, { align: "auto" });
          return next;
        });
      } else if (event.key === "Enter") {
        const focusedRow = tableRows[activeRowIndex]?.original;
        if (focusedRow) {
          event.preventDefault();
          updateUrlParams({ trace: focusedRow.id });
        }
      } else if (event.key === "Escape" && selectedTraceId) {
        event.preventDefault();
        updateUrlParams({ trace: null });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeRowIndex, rowVirtualizer, selectedTraceId, tableRows, updateUrlParams]);

  const activeFilterCount =
    (activeStatus !== "all" ? 1 : 0) +
    (activeService !== "all" ? 1 : 0) +
    (activeGuardrail !== "all" ? 1 : 0) +
    (activeEnv !== "all" ? 1 : 0);

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="max-h-[48dvh] shrink-0 overflow-y-auto border-b border-[var(--border-whisper)] bg-[var(--bg-canvas)] px-3 py-3 md:max-h-none md:overflow-visible md:px-4">
          <RefundStory />
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h1 className="text-[clamp(1.25rem,1.5vw,1.5rem)] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              Agent traces
            </h1>
            <p className="tabular-telemetry font-mono text-[12px] text-[var(--ink-muted)]">
              Showing {formatInt(rows.length)} of {formatInt(totalEstimate)} traces
              {isFetching && !isFetchingNextPage ? " · updating…" : ""}
            </p>
          </div>

          <section
            aria-label="Workspace telemetry summary"
            className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4"
          >
            <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] px-3 py-2.5">
              <p className="text-[11px] text-[var(--ink-muted)]">Total traces</p>
              <p className="tabular-telemetry mt-1 font-mono text-[16px] font-semibold text-[var(--ink-primary)]">
                {formatInt(totalEstimate)}
              </p>
            </div>
            <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] px-3 py-2.5">
              <p className="text-[11px] text-[var(--ink-muted)]">p95 latency</p>
              <p className="tabular-telemetry mt-1 font-mono text-[16px] font-semibold text-[var(--ink-primary)]">
                {formatLatency(summary.p95LatencyMs)}
              </p>
            </div>
            <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] px-3 py-2.5">
              <p className="text-[11px] text-[var(--ink-muted)]">Period spend</p>
              <p className="tabular-telemetry mt-1 font-mono text-[16px] font-semibold text-[var(--accent-brand-text)]">
                {formatMicrocents(summary.totalCostMicrocents)}
              </p>
            </div>
            <Link
              href="/hitl"
              className="group rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] px-3 py-2.5 [@media(hover:hover)]:hover:border-[var(--border-hover)]"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-[var(--ink-muted)]">Pending HITL</p>
                <span
                  className={
                    pendingCount > 0
                      ? "h-2 w-2 rounded-full bg-[var(--accent-spark)]"
                      : "h-2 w-2 rounded-full bg-[var(--status-pass)]"
                  }
                  aria-hidden="true"
                />
              </div>
              <p className="tabular-telemetry mt-1 font-mono text-[16px] font-semibold text-[var(--accent-spark)]">
                {formatInt(pendingCount)}
              </p>
            </Link>
          </section>
        </div>

        <div className="shrink-0 space-y-2 border-b border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] px-3 py-2.5 md:px-4">
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchDraft}
                onChange={(e) => {
                  searchDirtyRef.current = true;
                  setSearchDraft(e.target.value);
                }}
                aria-label="Filter traces by trace ID, service, or model"
                placeholder="Filter trace ID, service, or model…"
                className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] pl-8 pr-3 text-[16px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] md:text-[13px] [@media(pointer:fine)]:min-h-8"
              />
            </div>

            <button
              type="button"
              onClick={() => setMobileFilterOpen(true)}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--ink-primary)] md:hidden"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Filters</span>
              {activeFilterCount > 0 ? (
                <span className="tabular-telemetry rounded bg-[var(--accent-brand-badge-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent-brand-text)]">
                  {activeFilterCount}
                </span>
              ) : null}
            </button>

            <div className="hidden items-center gap-2 md:flex">
              <select
                aria-label="Filter by service"
                value={activeService}
                onChange={(e) => updateUrlParams({ service: e.target.value })}
                className="min-h-[44px] rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                {SERVICE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by guardrail"
                value={activeGuardrail}
                onChange={(e) => updateUrlParams({ guardrail: e.target.value })}
                className="min-h-[44px] rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                {GUARDRAIL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by environment"
                value={activeEnv}
                onChange={(e) => updateUrlParams({ env: e.target.value })}
                className="hidden min-h-[44px] rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--ink-primary)] xl:block [@media(pointer:fine)]:min-h-8"
              >
                {ENV_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="Sort traces"
                value={`${activeSort}:${activeDir}`}
                onChange={(e) => {
                  const [sort, dir] = e.target.value.split(":");
                  updateUrlParams({
                    sort: sort === "started_at" ? null : (sort ?? null),
                    dir: dir === "desc" ? null : (dir ?? null),
                  });
                }}
                className="min-h-[44px] rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                <option value="started_at:desc">Newest first</option>
                <option value="started_at:asc">Oldest first</option>
                <option value="latency_ms:desc">Slowest latency</option>
                <option value="cost_microcents:desc">Highest cost</option>
              </select>
            </div>
          </div>

          <div className="hidden flex-wrap items-center justify-between gap-2 md:flex">
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter by trace status">
              {STATUS_PILLS.map((pill) => {
                const selected = activeStatus === pill.value;
                return (
                  <button
                    key={pill.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => updateUrlParams({ status: pill.value })}
                    className={
                      selected
                        ? "min-h-[36px] rounded-md border border-[rgba(76,192,230,0.35)] bg-[var(--accent-brand-badge-bg)] px-2.5 text-[12px] font-medium text-[var(--accent-brand-text)] [@media(pointer:fine)]:min-h-7"
                        : "min-h-[36px] rounded-md border border-[var(--border-whisper)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--ink-secondary)] [@media(hover:hover)]:hover:border-[var(--border-hover)] [@media(hover:hover)]:hover:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-7"
                    }
                  >
                    {pill.label}
                  </button>
                );
              })}
            </div>
            <span className="hidden font-mono text-[11px] text-[var(--ink-muted)] xl:inline">
              J / K navigate · Enter inspect · Esc close
            </span>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-x-auto">
        <div className={tier === "desktop" ? "flex min-h-0 min-w-[1060px] flex-1 flex-col" : "flex min-h-0 flex-1 flex-col"}>
        {tier === "desktop" ? (
          <div
            aria-hidden="true"
            className="grid shrink-0 grid-cols-[152px_124px_minmax(130px,1fr)_96px_116px_80px_84px_88px_78px_36px] items-center gap-2 border-b border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] px-4 py-2 text-[11px] font-medium text-[var(--ink-muted)]"
          >
            <span>Trace ID</span>
            <span>Service</span>
            <span>Model</span>
            <span>Status</span>
            <span>Guardrail</span>
            <span className="text-right">Latency</span>
            <span className="text-right">Tokens</span>
            <span className="text-right">Cost</span>
            <span className="text-right">Started</span>
            <span className="sr-only">Star</span>
          </div>
        ) : tier === "tablet" ? (
          <div
            aria-hidden="true"
            className="grid shrink-0 grid-cols-[minmax(180px,1.5fr)_96px_112px_78px_82px] items-center gap-2 border-b border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] px-3 py-2 text-[11px] font-medium text-[var(--ink-muted)]"
          >
            <span>Service / Trace</span>
            <span>Status</span>
            <span>Guardrail</span>
            <span className="text-right">Latency</span>
            <span className="text-right">Cost</span>
          </div>
        ) : null}

        <div
          ref={scrollParentRef}
          className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-[var(--bg-canvas)]"
          role="list"
          tabIndex={0}
          aria-label="Virtualized traces ledger"
        >
          {isPending ? <p role="status" className="p-6 text-[var(--ink-secondary)]">Loading traces…</p> : isError && !data ? (
            <div role="alert" className="p-6 text-[var(--ink-secondary)]">Traces could not be loaded. <button type="button" onClick={() => void refetch()} className="min-h-11 underline">Retry</button></div>
          ) : tableRows.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 px-4 py-16 text-center">
              <p className="text-[14px] font-medium text-[var(--ink-primary)]">
                No traces match the active filters
              </p>
              <p className="max-w-sm text-[13px] text-[var(--ink-secondary)]">
                Reset your filters or click Run HITL agent to ingest a live trace into Postgres.
              </p>
              <button
                type="button"
                onClick={() => {
                  searchDirtyRef.current = false;
                  setSearchDraft("");
                  updateUrlParams({
                    q: null,
                    status: null,
                    service: null,
                    guardrail: null,
                    env: null,
                    sort: null,
                    dir: null,
                  });
                }}
                className="min-h-[44px] rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-3.5 text-[13px] font-medium text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-8"
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                position: "relative",
                width: "100%",
              }}
            >
              {virtualItems.map((virtualRow) => {
                const row = tableRows[virtualRow.index];
                if (!row) return null;
                const trace = row.original;
                const isSelected = selectedTraceId === trace.id;
                const isKeyboardActive = activeRowIndex === virtualRow.index;
                const isFlashing = rollbackFlashTraceId === trace.id;
                const statusBadge = getStatusBadgeStyle(trace.status);
                const guardrailLabel = getGuardrailLabel(trace.guardrailHit);

                const rowSurfaceClass = isFlashing
                  ? "border-b border-[var(--status-fail)] bg-[var(--status-fail-badge-bg)]"
                  : isSelected
                    ? "border-b border-[var(--border-whisper)] bg-[var(--bg-subtle)]"
                    : isKeyboardActive
                      ? "border-b border-[var(--border-whisper)] bg-[var(--bg-surface-solid)]"
                      : "border-b border-[var(--border-whisper)] bg-[var(--bg-canvas)] [@media(hover:hover)]:hover:bg-[var(--bg-raised)]";

                if (tier === "phone") {
                  return (
                    <div
                      key={row.id}
                    role="listitem"
                    aria-posinset={virtualRow.index + 1}
                    aria-setsize={hasNextPage ? -1 : tableRows.length}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${virtualRow.size}px`,
                        transform: `translate3d(0, ${virtualRow.start}px, 0)`,
                      }}
                      className={rowSurfaceClass}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setActiveRowIndex(virtualRow.index);
                          updateUrlParams({ trace: trace.id });
                        }}
                        className="flex h-full w-full flex-col justify-center gap-1.5 px-3 text-left"
                      >
                        <span className="flex w-full items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                              {trace.serviceName}
                            </span>
                            {trace.starred ? (
                              <Star
                                className="h-3 w-3 shrink-0 fill-[var(--accent-spark)] text-[var(--accent-spark)]"
                                aria-hidden="true"
                              />
                            ) : null}
                            {trace.reviewed ? (
                              <CheckCircle2
                                className="h-3 w-3 shrink-0 text-[var(--status-pass)]"
                                aria-hidden="true"
                              />
                            ) : null}
                          </span>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${statusBadge.className}`}
                          >
                            {statusBadge.label}
                          </span>
                        </span>

                        <span className="flex w-full items-center justify-between gap-2 text-[11px]">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate font-mono text-[var(--ink-secondary)]">
                              {trace.externalTraceId}
                            </span>
                            {guardrailLabel ? (
                              <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent-spark)]">
                                {guardrailLabel}
                              </span>
                            ) : null}
                          </span>
                          <span className="tabular-telemetry flex shrink-0 items-center gap-2 font-mono">
                            <span className="text-[var(--ink-primary)]">
                              {formatLatency(trace.latencyMs)}
                            </span>
                            <span className="text-[var(--accent-brand-text)]">
                              {formatMicrocents(trace.costMicrocents)}
                            </span>
                          </span>
                        </span>
                      </button>
                    </div>
                  );
                }

                if (tier === "tablet") {
                  return (
                    <div
                      key={row.id}
                    role="listitem"
                    aria-posinset={virtualRow.index + 1}
                    aria-setsize={hasNextPage ? -1 : tableRows.length}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${virtualRow.size}px`,
                        transform: `translate3d(0, ${virtualRow.start}px, 0)`,
                      }}
                      className={rowSurfaceClass}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setActiveRowIndex(virtualRow.index);
                          updateUrlParams({ trace: trace.id });
                        }}
                        className="grid h-full w-full grid-cols-[minmax(180px,1.5fr)_96px_112px_78px_82px] items-center gap-2 px-3 text-left"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] font-medium text-[var(--ink-primary)]">
                            {trace.serviceName}
                          </span>
                          <span className="block truncate font-mono text-[11px] text-[var(--ink-secondary)]">
                            {trace.externalTraceId}
                          </span>
                        </span>
                        <span>
                          <span
                            className={`inline-block rounded px-1.5 py-0.5 font-mono text-[11px] ${statusBadge.className}`}
                          >
                            {statusBadge.label}
                          </span>
                        </span>
                        <span className="truncate font-mono text-[11px] text-[var(--ink-secondary)]">
                          {guardrailLabel ?? "—"}
                        </span>
                        <span className="tabular-telemetry text-right font-mono text-[12px] text-[var(--ink-primary)]">
                          {formatLatency(trace.latencyMs)}
                        </span>
                        <span className="tabular-telemetry text-right font-mono text-[12px] text-[var(--accent-brand-text)]">
                          {formatMicrocents(trace.costMicrocents)}
                        </span>
                      </button>
                    </div>
                  );
                }

                return (
                  <div
                    key={row.id}
                    role="listitem"
                    aria-posinset={virtualRow.index + 1}
                    aria-setsize={hasNextPage ? -1 : tableRows.length}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${virtualRow.size}px`,
                      transform: `translate3d(0, ${virtualRow.start}px, 0)`,
                    }}
                    className={`grid grid-cols-[1fr_36px] items-center px-4 ${rowSurfaceClass}`}
                  >
                    <button
                      type="button"
                      aria-label={`Inspect trace ${trace.externalTraceId}, service ${trace.serviceName}, model ${trace.model}, status ${statusBadge.label}, guardrail ${guardrailLabel ?? "none"}, latency ${formatLatency(trace.latencyMs)}, cost ${formatMicrocents(trace.costMicrocents)}`}
                      onClick={() => {
                        setActiveRowIndex(virtualRow.index);
                        updateUrlParams({ trace: trace.id });
                      }}
                      className="grid h-full w-full grid-cols-[152px_124px_minmax(130px,1fr)_96px_116px_80px_84px_88px_78px] items-center gap-2 text-left text-[13px]"
                    >
                      <span className="flex min-w-0 items-center gap-1.5 font-mono text-[12px] text-[var(--ink-primary)]">
                        <span className="truncate">{trace.externalTraceId}</span>
                        {trace.reviewed ? (
                          <CheckCircle2
                            className="h-3.5 w-3.5 shrink-0 text-[var(--status-pass)]"
                            aria-label="Reviewed"
                          />
                        ) : null}
                      </span>
                      <span className="truncate text-[var(--ink-primary)]">
                        {trace.serviceName}
                      </span>
                      <span className="truncate font-mono text-[12px] text-[var(--ink-secondary)]">
                        {trace.model}
                      </span>
                      <span>
                        <span
                          className={`inline-block rounded px-1.5 py-0.5 font-mono text-[11px] ${statusBadge.className}`}
                        >
                          {statusBadge.label}
                        </span>
                      </span>
                      <span className="truncate font-mono text-[11px] text-[var(--ink-secondary)]">
                        {guardrailLabel ? (
                          <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[var(--accent-spark)]">
                            {guardrailLabel}
                          </span>
                        ) : (
                          "—"
                        )}
                      </span>
                      <span className="tabular-telemetry text-right font-mono text-[12px] text-[var(--ink-primary)]">
                        {formatLatency(trace.latencyMs)}
                      </span>
                      <span className="tabular-telemetry text-right font-mono text-[12px] text-[var(--ink-secondary)]">
                        {formatInt(trace.tokensIn + trace.tokensOut)}
                      </span>
                      <span className="tabular-telemetry text-right font-mono text-[12px] text-[var(--accent-brand-text)]">
                        {formatMicrocents(trace.costMicrocents)}
                      </span>
                      <span className="tabular-telemetry text-right font-mono text-[11px] text-[var(--ink-secondary)]">
                        {formatTimestamp(trace.startedAt)}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={!canAnnotate}
                      aria-label={trace.starred ? "Unstar trace" : "Star trace"}
                      aria-pressed={trace.starred}
                      onClick={() => void handleToggleFlag(trace.id, "starred", !trace.starred)}
                      className="inline-flex h-8 w-8 items-center justify-center rounded text-[var(--ink-secondary)] active:scale-[0.95] disabled:opacity-40 [@media(hover:hover)]:hover:bg-[var(--bg-subtle)] [@media(hover:hover)]:hover:text-[var(--accent-spark)]"
                    >
                      <Star
                        className={
                          trace.starred
                            ? "h-3.5 w-3.5 fill-[var(--accent-spark)] text-[var(--accent-spark)]"
                            : "h-3.5 w-3.5"
                        }
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {isFetchNextPageError ? <p role="alert" className="p-4">More traces could not be loaded. <button type="button" onClick={() => void fetchNextPage()} className="min-h-11 underline">Retry next page</button></p> : null}
          {isFetchingNextPage ? (
            <div className="flex items-center justify-center gap-2 py-4 font-mono text-[12px] text-[var(--ink-secondary)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-brand-text)]" />
              <span>Loading next 100 traces…</span>
            </div>
          ) : null}

          {showJumpTop ? (
            <button
              type="button"
              onClick={() => rowVirtualizer.scrollToIndex(0, { align: "start" })}
              className="fixed bottom-[72px] right-4 z-30 inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[var(--border-hover)] bg-[var(--bg-surface-solid)] px-3.5 text-[12px] font-medium text-[var(--ink-primary)] md:bottom-5"
            >
              <ArrowUp className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brand-text)]" />
              <span>Jump to top</span>
            </button>
          ) : null}
        </div>
      </div>

      </div></div>
      <TraceWaterfallInspector
        traceId={selectedTraceId}
        onClose={() => updateUrlParams({ trace: null })}
        onToggleFlag={(id, field, val) => void handleToggleFlag(id, field, val)}
        rollbackFlashTraceId={rollbackFlashTraceId}
        canAnnotate={canAnnotate}
      />

      <Dialog.Root open={mobileFilterOpen} onOpenChange={setMobileFilterOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-50 bg-[rgba(5,11,15,0.82)]" />
          <Dialog.Popup
            aria-label="Filter traces"
            className="fixed inset-x-0 bottom-0 z-50 max-h-[82dvh] overflow-y-auto rounded-t-xl border-t border-[var(--border-hover)] bg-[var(--bg-surface-solid)] p-4 pb-[calc(16px+env(safe-area-inset-bottom))] overscroll-contain"
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-[var(--ink-primary)]">
                Filter traces
              </h2>
              <button
                type="button"
                aria-label="Close filters"
                onClick={() => setMobileFilterOpen(false)}
                className="inline-flex h-[44px] w-[44px] items-center justify-center rounded-md text-[var(--ink-secondary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <p className="mb-2 text-[12px] font-medium text-[var(--ink-secondary)]">Status</p>
                <div className="grid grid-cols-2 gap-2">
                  {STATUS_PILLS.map((pill) => {
                    const selected = activeStatus === pill.value;
                    return (
                      <button
                        key={pill.value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => updateUrlParams({ status: pill.value })}
                        className={
                          selected
                            ? "min-h-[44px] rounded-md border border-[rgba(76,192,230,0.4)] bg-[var(--accent-brand-badge-bg)] px-3 text-[13px] font-medium text-[var(--accent-brand-text)]"
                            : "min-h-[44px] rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[13px] text-[var(--ink-secondary)]"
                        }
                      >
                        {pill.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3">
                <label className="space-y-1 text-[12px] text-[var(--ink-secondary)]">
                  <span>Service</span>
                  <select
                    value={activeService}
                    onChange={(e) => updateUrlParams({ service: e.target.value })}
                    className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[16px] text-[var(--ink-primary)]"
                  >
                    {SERVICE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 text-[12px] text-[var(--ink-secondary)]">
                  <span>Guardrail</span>
                  <select
                    value={activeGuardrail}
                    onChange={(e) => updateUrlParams({ guardrail: e.target.value })}
                    className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[16px] text-[var(--ink-primary)]"
                  >
                    {GUARDRAIL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 text-[12px] text-[var(--ink-secondary)]">
                  <span>Sort order</span>
                  <select
                    value={`${activeSort}:${activeDir}`}
                    onChange={(e) => {
                      const [sort, dir] = e.target.value.split(":");
                      updateUrlParams({
                        sort: sort === "started_at" ? null : (sort ?? null),
                        dir: dir === "desc" ? null : (dir ?? null),
                      });
                    }}
                    className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[16px] text-[var(--ink-primary)]"
                  >
                    <option value="started_at:desc">Newest first</option>
                    <option value="started_at:asc">Oldest first</option>
                    <option value="latency_ms:desc">Slowest latency</option>
                    <option value="cost_microcents:desc">Highest cost</option>
                  </select>
                </label>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    searchDirtyRef.current = false;
                    setSearchDraft("");
                    updateUrlParams({
                      q: null,
                      status: null,
                      service: null,
                      guardrail: null,
                      env: null,
                      sort: null,
                      dir: null,
                    });
                    setMobileFilterOpen(false);
                  }}
                  className="min-h-[44px] flex-1 rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] text-[13px] font-medium text-[var(--ink-primary)]"
                >
                  Reset
                </button>
                <button
                  type="button"
                  onClick={() => setMobileFilterOpen(false)}
                  className="min-h-[44px] flex-1 rounded-md bg-[var(--accent-brand)] text-[13px] font-semibold text-[var(--accent-brand-ink)]"
                >
                  Apply
                </button>
              </div>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
