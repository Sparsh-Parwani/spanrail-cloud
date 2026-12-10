import { and, eq } from "drizzle-orm";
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

  const [cp] = await db
    .select()
    .from(hitlCheckpoints)
    .where(and(eq(hitlCheckpoints.id, id), tenantFilter))
    .limit(1);

  if (!cp) {
    return NextResponse.json({ error: "Checkpoint not found." }, { status: 404 });
  }

  let effectiveState = cp.state;
  if (
    cp.state === "PENDING_APPROVAL" &&
    cp.expiresAt &&
    cp.expiresAt.getTime() <= Date.now()
  ) {
    effectiveState = "EXPIRED";
    await db
      .update(hitlCheckpoints)
      .set({ state: "EXPIRED", updatedAt: new Date() })
      .where(and(eq(hitlCheckpoints.id, cp.id), eq(hitlCheckpoints.state, "PENDING_APPROVAL")));
  }

  return NextResponse.json({
    id: cp.id,
    traceId: cp.traceId,
    state: effectiveState,
    sourceKind: cp.sourceKind,
    agentName: cp.agentName,
    toolName: cp.toolName,
    proposedPayload: cp.proposedPayload,
    editedPayload: cp.editedPayload,
    decisionNote: cp.decisionNote,
    decidedByLabel: cp.decidedByLabel,
    executionResult: cp.executionResult,
    webhookStatus: cp.webhookStatus,
    decidedAt: cp.decidedAt ? cp.decidedAt.toISOString() : null,
    expiresAt: cp.expiresAt ? cp.expiresAt.toISOString() : null,
  });
}