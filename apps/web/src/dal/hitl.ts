import "server-only";
import crypto from "node:crypto";
import { and, desc, eq, gt, or, sql } from "drizzle-orm";
import { assertCapability, type WorkspaceContext } from "@/dal/context";
import {
  getTenantPolicy,
  incrementSandboxWriteCount,
  maybeTriggerSimulatedFailure,
  NotFoundError,
} from "@/dal/traces";
import { db } from "@/db";
import { hitlCheckpoints, spans, traces } from "@/db/schema";

export class ConflictError extends Error {
  readonly status = 409;
  readonly code = "CONFLICT";
  constructor(message = "Checkpoint was already decided or modified by another operator.") {
    super(message);
    this.name = "ConflictError";
  }
}

export interface HitlCheckpointDto {
  id: string;
  seq: number;
  traceId: string;
  spanId: string | null;
  agentName: string;
  toolName: string;
  riskReason: string;
  irreversible: boolean;
  confidenceBps: number;
  estimatedImpactCents: number;
  proposedPayload: Record<string, unknown>;
  editedPayload: Record<string, unknown> | null;
  state: string;
  version: number;
  decidedByLabel: string | null;
  decisionNote: string | null;
  executionResult: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
}

function mapCheckpointRow(row: typeof hitlCheckpoints.$inferSelect): HitlCheckpointDto {
  return {
    id: row.id,
    seq: Number(row.seq),
    traceId: row.traceId,
    spanId: row.spanId,
    agentName: row.agentName,
    toolName: row.toolName,
    riskReason: row.riskReason,
    irreversible: row.irreversible,
    confidenceBps: row.confidenceBps,
    estimatedImpactCents: row.estimatedImpactCents,
    proposedPayload: row.proposedPayload,
    editedPayload: row.editedPayload,
    state: row.state,
    version: row.version,
    decidedByLabel: row.decidedByLabel,
    decisionNote: row.decisionNote,
    executionResult: row.executionResult,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
  };
}

export async function listHitlCheckpoints(
  ctx: WorkspaceContext,
  options?: { state?: "pending" | "history" | "all"; limit?: number }
): Promise<HitlCheckpointDto[]> {
  assertCapability(ctx, "hitl:read");
  const limit = Math.max(1, Math.min(100, options?.limit ?? 50));
  const tenantFilter =
    ctx.kind === "org"
      ? eq(hitlCheckpoints.orgId, ctx.orgId)
      : eq(hitlCheckpoints.sandboxId, ctx.sandboxId);

  const stateFilter =
    options?.state === "pending"
      ? eq(hitlCheckpoints.state, "PENDING_APPROVAL")
      : options?.state === "history"
        ? sql`${hitlCheckpoints.state} <> 'PENDING_APPROVAL'`
        : undefined;

  const rows = await db
    .select()
    .from(hitlCheckpoints)
    .where(stateFilter ? and(tenantFilter, stateFilter) : tenantFilter)
    .orderBy(
      sql`CASE WHEN ${hitlCheckpoints.state} = 'PENDING_APPROVAL' THEN 0 ELSE 1 END ASC`,
      desc(hitlCheckpoints.seq)
    )
    .limit(limit);

  return rows.map(mapCheckpointRow);
}

export async function getHitlCheckpointsDelta(
  ctx: WorkspaceContext,
  afterSeq: number,
  afterUpdatedAtMs: number
): Promise<HitlCheckpointDto[]> {
  assertCapability(ctx, "hitl:read");
  const tenantFilter =
    ctx.kind === "org"
      ? eq(hitlCheckpoints.orgId, ctx.orgId)
      : eq(hitlCheckpoints.sandboxId, ctx.sandboxId);

  const sinceDate = new Date(Math.max(0, afterUpdatedAtMs));

  const rows = await db
    .select()
    .from(hitlCheckpoints)
    .where(
      and(
        tenantFilter,
        or(gt(hitlCheckpoints.seq, afterSeq), gt(hitlCheckpoints.updatedAt, sinceDate))
      )
    )
    .orderBy(desc(hitlCheckpoints.updatedAt), desc(hitlCheckpoints.seq))
    .limit(50);

  return rows.map(mapCheckpointRow);
}

export async function decideHitlCheckpoint(
  ctx: WorkspaceContext,
  input: {
    checkpointId: string;
    expectedVersion: number;
    decision: "approve" | "edit_approve" | "reject";
    editedPayload?: Record<string, unknown> | null;
    note?: string | null;
  }
): Promise<{ checkpoint: HitlCheckpointDto; resumedSpanId: string }> {
  assertCapability(ctx, "hitl:decide");
  await maybeTriggerSimulatedFailure(ctx);

  const tenantFilter =
    ctx.kind === "org"
      ? eq(hitlCheckpoints.orgId, ctx.orgId)
      : eq(hitlCheckpoints.sandboxId, ctx.sandboxId);

  const policy = await getTenantPolicy(ctx);
  const operatorLabel =
    ctx.kind === "org" ? `${ctx.userName} (${ctx.role})` : "Sandbox Operator";
  const decidedByUserId = ctx.kind === "org" ? ctx.userId : null;

  if (ctx.kind === "sandbox") {
    await incrementSandboxWriteCount(ctx.sandboxId, 1);
  }

  const intermediateState =
    input.decision === "approve"
      ? "APPROVED"
      : input.decision === "edit_approve"
        ? "EDITED_APPROVED"
        : "REJECTED_RETRYING";

  const now = new Date();

  const locked = await db
    .update(hitlCheckpoints)
    .set({
      state: intermediateState,
      editedPayload:
        input.decision === "edit_approve" ? (input.editedPayload ?? null) : null,
      decisionNote: input.note?.trim() || null,
      decidedByUserId,
      decidedByLabel: operatorLabel,
      decidedAt: now,
      updatedAt: now,
      version: sql`${hitlCheckpoints.version} + 1`,
    })
    .where(
      and(
        eq(hitlCheckpoints.id, input.checkpointId),
        eq(hitlCheckpoints.state, "PENDING_APPROVAL"),
        eq(hitlCheckpoints.version, input.expectedVersion),
        tenantFilter
      )
    )
    .returning();

  const checkpoint = locked[0];
  if (!checkpoint) {
    const [existing] = await db
      .select({ id: hitlCheckpoints.id, state: hitlCheckpoints.state, version: hitlCheckpoints.version })
      .from(hitlCheckpoints)
      .where(and(eq(hitlCheckpoints.id, input.checkpointId), tenantFilter))
      .limit(1);

    if (!existing) {
      throw new NotFoundError("HITL checkpoint not found for this workspace.");
    }
    throw new ConflictError(
      `Checkpoint already transitioned to ${existing.state} (v${existing.version}).`
    );
  }

  // Execute stateless server-side resumption & append real spans to the trace
  const effectivePayload =
    input.decision === "edit_approve" && input.editedPayload
      ? input.editedPayload
      : checkpoint.proposedPayload;

  let executionResult: Record<string, unknown>;
  let resumedSpanName: string;
  let resumedSpanKind: "tool" | "hitl";

  if (input.decision === "reject") {
    const safeCapCents = Math.max(5_000, policy.hitlSpendThresholdCents - 5_000);
    const replanPayload =
      checkpoint.toolName === "issue_refund"
        ? {
            ...checkpoint.proposedPayload,
            amount_cents: Math.min(
              Number(checkpoint.proposedPayload.amount_cents ?? safeCapCents),
              safeCapCents
            ),
            replan_mode: "bounded_policy_cap",
          }
        : {
            ...checkpoint.proposedPayload,
            dry_run_only: true,
            replan_mode: "read_only_fallback",
          };

    executionResult = {
      outcome: "rejected_and_replanned",
      retry_attempts: 1,
      operator_note: input.note?.trim() || "Rejected by operator — bounded policy retry executed.",
      replanned_payload: replanPayload,
      settlement_id: `rpl_${crypto.randomBytes(5).toString("hex")}`,
      resumed_at: new Date().toISOString(),
    };
    resumedSpanName = `hitl.bounded_retry:${checkpoint.toolName}`;
    resumedSpanKind = "hitl";
  } else {
    executionResult = {
      outcome: input.decision === "edit_approve" ? "edited_and_executed" : "approved_and_executed",
      tool: checkpoint.toolName,
      executed_payload: effectivePayload,
      settlement_id: `exe_${crypto.randomBytes(5).toString("hex")}`,
      approved_by: operatorLabel,
      resumed_at: new Date().toISOString(),
    };
    resumedSpanName = `tool.${checkpoint.toolName}:resumed`;
    resumedSpanKind = "tool";
  }

  const [traceRow] = await db
    .select({ id: traces.id, latencyMs: traces.latencyMs, tokensOut: traces.tokensOut })
    .from(traces)
    .where(eq(traces.id, checkpoint.traceId))
    .limit(1);

  const [rootSpan] = await db
    .select({ id: spans.id })
    .from(spans)
    .where(and(eq(spans.traceId, checkpoint.traceId), sql`${spans.parentSpanId} IS NULL`))
    .limit(1);

  const resumedSpanId = crypto.randomUUID();
  const synthSpanId = crypto.randomUUID();
  const baseOffset = Math.max(120, traceRow?.latencyMs ?? 800);
  const resumeDurationMs = input.decision === "reject" ? 185 : 94;
  const synthDurationMs = 112;

  const [finalCheckpoint] = await db.transaction(async (tx) => {
    await tx.insert(spans).values([
      {
        id: resumedSpanId,
        traceId: checkpoint.traceId,
        parentSpanId: rootSpan?.id ?? null,
        name: resumedSpanName,
        kind: resumedSpanKind,
        status: "ok",
        startOffsetMs: baseOffset,
        durationMs: resumeDurationMs,
        tokensIn: 0,
        tokensOut: 0,
        costMicrocents: 0,
        attributesJson: {
          decision: input.decision,
          operator: operatorLabel,
          decision_note: input.note?.trim() || null,
          execution_result: executionResult,
        },
      },
      {
        id: synthSpanId,
        traceId: checkpoint.traceId,
        parentSpanId: rootSpan?.id ?? null,
        name: "llm.resume_synthesis",
        kind: "llm",
        status: "ok",
        startOffsetMs: baseOffset + resumeDurationMs,
        durationMs: synthDurationMs,
        tokensIn: 240,
        tokensOut: 88,
        costMicrocents: 106,
        attributesJson: {
          resumed_from_checkpoint_id: checkpoint.id,
          finish_reason: "stop",
        },
      },
    ]);

    await tx
      .update(traces)
      .set({
        status: "ok",
        latencyMs: baseOffset + resumeDurationMs + synthDurationMs,
        tokensOut: (traceRow?.tokensOut ?? 0) + 88,
      })
      .where(
        and(
          eq(traces.id, checkpoint.traceId),
          eq(traces.isFixtureBase, false)
        )
      );

    return tx
      .update(hitlCheckpoints)
      .set({
        state: "COMPLETED",
        executionResult,
        updatedAt: new Date(),
      })
      .where(eq(hitlCheckpoints.id, checkpoint.id))
      .returning();
  });

  return {
    checkpoint: mapCheckpointRow(finalCheckpoint ?? checkpoint),
    resumedSpanId,
  };
}