import { and, eq, sql } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveWorkspaceContext, verifyOrgApiKeyHeader } from "@/dal/context";
import { db } from "@/db";
import { hitlCheckpoints } from "@/db/schema";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Checkpoint not found." }, { status: 404 });
  }

  const authHeader = request.headers.get("authorization");
  let tenantFilter;
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    const verified = await verifyOrgApiKeyHeader(authHeader);
    if (!verified) {
      return NextResponse.json({ error: "Invalid API key." }, { status: 401 });
    }
    tenantFilter = eq(hitlCheckpoints.orgId, verified.orgId);
  } else {
    const ctx = await resolveWorkspaceContext();
    if (!ctx || ctx.kind === "readonly_preview") {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    tenantFilter =
      ctx.kind === "org"
        ? eq(hitlCheckpoints.orgId, ctx.orgId)
        : eq(hitlCheckpoints.sandboxId, ctx.sandboxId);
  }

  await db.update(hitlCheckpoints).set({
    state: "EXPIRED", updatedAt: sql`clock_timestamp()`, version: sql`${hitlCheckpoints.version} + 1`,
  }).where(and(eq(hitlCheckpoints.id, id), tenantFilter,
    eq(hitlCheckpoints.state, "PENDING_APPROVAL"), sql`${hitlCheckpoints.expiresAt} <= clock_timestamp()`));

  const [cp] = await db
    .select()
    .from(hitlCheckpoints)
    .where(and(eq(hitlCheckpoints.id, id), tenantFilter))
    .limit(1);

  if (!cp) {
    return NextResponse.json({ error: "Checkpoint not found." }, { status: 404 });
  }

  return NextResponse.json({
    id: cp.id,
    traceId: cp.traceId,
    state: cp.state,
    sourceKind: cp.sourceKind,
    agentName: cp.agentName,
    toolName: cp.toolName,
    proposedPayload: cp.proposedPayload,
    editedPayload: cp.editedPayload,
    decisionNote: cp.decisionNote,
    decidedByLabel: cp.decidedByLabel,
    executionResult: cp.executionResult,
    workerStatus: cp.workerStatus,
    workerTraceId: cp.workerTraceId,
    workerReportedAt: cp.workerReportedAt ? cp.workerReportedAt.toISOString() : null,
    webhookStatus: cp.webhookStatus,
    decidedAt: cp.decidedAt ? cp.decidedAt.toISOString() : null,
    expiresAt: cp.expiresAt ? cp.expiresAt.toISOString() : null,
  });
}
