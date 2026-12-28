import "server-only";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { hitlCheckpoints, spans, traces } from "@/db/schema";
import type { RawTraceForGuardrails } from "@/lib/guardrails";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Tenant = { kind: "org"; orgId: string } | { kind: "sandbox"; sandboxId: string };

/** The span attribute that names the approval request a tool call carried out. */
export const CHECKPOINT_ATTRIBUTE = "spanrail.checkpoint_id";
/** The model name on a trace that an approval request opened for itself. */
export const REQUEST_TRACE_MODEL = "external-sdk";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WorkerReport {
  checkpointId: string;
  traceId: string;
  status: "succeeded" | "failed";
}

/**
 * Connects a worker's traces to the approved requests they carried out. A request in another
 * workspace, or one that nobody approved, is left alone. A success is final; a failure can be
 * replaced by a later report, so a retried worker ends on its last result.
 */
export async function recordWorkerReports(
  tx: Transaction,
  target: { kind: "org"; orgId: string } | { kind: "sandbox"; sandboxId: string },
  reports: WorkerReport[]
): Promise<string[]> {
  if (reports.length === 0) return [];
  const byId = new Map(reports.map((report) => [report.checkpointId, report]));
  // Lock every row, in one order, before the first update takes the workspace's sequence lock.
  const rows = await tx
    .select({
      id: hitlCheckpoints.id,
      traceId: hitlCheckpoints.traceId,
      spanId: hitlCheckpoints.spanId,
      workerStatus: hitlCheckpoints.workerStatus,
    })
    .from(hitlCheckpoints)
    .where(
      and(
        inArray(hitlCheckpoints.id, [...byId.keys()]),
        target.kind === "org"
          ? eq(hitlCheckpoints.orgId, target.orgId)
          : eq(hitlCheckpoints.sandboxId, target.sandboxId),
        eq(hitlCheckpoints.sourceKind, "sdk"),
        inArray(hitlCheckpoints.state, ["APPROVED", "EDITED_APPROVED"])
      )
    )
    .orderBy(asc(hitlCheckpoints.id))
    .for("update");

  const linked: string[] = [];
  for (const row of rows) {
    if (row.workerStatus === "succeeded") continue;
    const report = byId.get(row.id)!;
    await tx
      .update(hitlCheckpoints)
      .set({ workerStatus: report.status, workerTraceId: report.traceId, workerReportedAt: new Date() })
      .where(eq(hitlCheckpoints.id, row.id));
    if (row.spanId && row.traceId !== report.traceId) {
      await tx
        .update(traces)
        .set({ status: report.status === "succeeded" ? "ok" : "error" })
        .where(eq(traces.id, row.traceId));
    }
    linked.push(row.id);
  }
  return linked;
}

function toWorkerStatus(status: string): WorkerReport["status"] | null {
  if (status === "ok" || status === "cached") return "succeeded";
  if (status === "error" || status === "blocked") return "failed";
  return null;
}

/**
 * Reads which approved requests a trace reports on. A span that names a request speaks for it;
 * the status of the whole trace counts only for a request that no span names.
 */
export function readWorkerReports(input: {
  traceId: string;
  traceStatus: string;
  checkpointId?: string | null;
  spans: Array<{ status: string; attributes: Record<string, unknown> }>;
}): WorkerReport[] {
  const reports = new Map<string, WorkerReport>();
  for (const span of input.spans) {
    const id = span.attributes[CHECKPOINT_ATTRIBUTE];
    const status = toWorkerStatus(span.status);
    if (typeof id !== "string" || !UUID.test(id) || !status) continue;
    const checkpointId = id.toLowerCase();
    if (reports.get(checkpointId)?.status === "succeeded") continue;
    reports.set(checkpointId, { checkpointId, traceId: input.traceId, status });
  }
  const own = input.checkpointId?.toLowerCase();
  const status = toWorkerStatus(input.traceStatus);
  if (own && status && !reports.has(own)) {
    reports.set(own, { checkpointId: own, traceId: input.traceId, status });
  }
  return [...reports.values()];
}

/**
 * A worker may ask for approval under its own trace ID and send that trace afterwards. The
 * request already opened a trace with that ID, so the worker's data fills it in, once.
 */
export async function fillRequestTrace(
  tx: Transaction,
  target: Tenant,
  item: RawTraceForGuardrails
): Promise<{ id: string; externalTraceId: string; checkpointId: string } | null> {
  const [request] = await tx
    .select({
      traceId: traces.id,
      externalTraceId: traces.externalTraceId,
      tags: traces.tags,
      confidenceBps: traces.confidenceBps,
      checkpointId: hitlCheckpoints.id,
      spanId: hitlCheckpoints.spanId,
    })
    .from(traces)
    .innerJoin(hitlCheckpoints, eq(hitlCheckpoints.traceId, traces.id))
    .where(
      and(
        target.kind === "org" ? eq(traces.orgId, target.orgId) : eq(traces.sandboxId, target.sandboxId),
        eq(traces.isFixtureBase, false),
        eq(traces.externalTraceId, item.externalTraceId),
        eq(traces.model, REQUEST_TRACE_MODEL),
        eq(hitlCheckpoints.sourceKind, "sdk"),
        isNotNull(hitlCheckpoints.spanId)
      )
    )
    .limit(1)
    // Not a full lock: a new approval request may still point at this trace meanwhile.
    .for("no key update", { of: traces });
  if (!request?.spanId) return null;
  // Read after the lock, so a decision that finished while we waited is seen.
  const [current] = await tx
    .select({ state: hitlCheckpoints.state })
    .from(hitlCheckpoints)
    .where(eq(hitlCheckpoints.id, request.checkpointId))
    .limit(1);

  await tx
    .update(traces)
    .set({
      serviceName: item.serviceName,
      environment: item.environment,
      promptVersion: item.promptVersion,
      model: item.model,
      provider: item.provider,
      // A run that already failed keeps its status; the decision only settles a waiting trace.
      status:
        current?.state === "PENDING_APPROVAL" && (item.status === "ok" || item.status === "cached")
          ? "pending_approval"
          : item.status,
      latencyMs: item.latencyMs,
      tokensIn: item.tokensIn,
      tokensOut: item.tokensOut,
      costMicrocents: item.costMicrocents,
      confidenceBps: item.confidenceBps ?? request.confidenceBps,
      tags: [...new Set([...request.tags, ...item.tags])],
      startedAt: item.startedAt,
    })
    .where(eq(traces.id, request.traceId));
  await tx
    .update(spans)
    .set({
      startOffsetMs: sql`greatest(0, extract(epoch FROM (${spans.createdAt} - ${item.startedAt.toISOString()}::timestamptz)) * 1000)::integer`,
    })
    .where(eq(spans.id, request.spanId));
  return { id: request.traceId, externalTraceId: request.externalTraceId, checkpointId: request.checkpointId };
}
