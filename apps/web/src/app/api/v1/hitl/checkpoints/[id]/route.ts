import { and, eq } from "drizzle-orm";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveWorkspaceContext, verifyOrgApiKeyHeader } from "@/dal/context";
import { expireHitlCheckpoints } from "@/dal/hitl";
import { scheduleHitlMaintenance } from "@/dal/hitl-messages";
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
  let tenant: { kind: "org"; orgId: string } | { kind: "sandbox"; sandboxId: string };
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    const verified = await verifyOrgApiKeyHeader(authHeader);
    if (!verified) {
      return NextResponse.json({ error: "Invalid API key." }, { status: 401 });
    }
    tenant = { kind: "org", orgId: verified.orgId };
  } else {
    const ctx = await resolveWorkspaceContext();
    if (!ctx || ctx.kind === "readonly_preview") {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }
    tenant = ctx;
  }

  await expireHitlCheckpoints(tenant);
  scheduleHitlMaintenance();

  const tenantFilter =
    tenant.kind === "org"
      ? eq(hitlCheckpoints.orgId, tenant.orgId)
      : eq(hitlCheckpoints.sandboxId, tenant.sandboxId);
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
