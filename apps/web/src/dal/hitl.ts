import "server-only";
import crypto from "node:crypto";
import { and, eq, gt, or, sql } from "drizzle-orm";
import { assertCapability, AuthorizationError, type WorkspaceContext } from "@/dal/context";
import {
  getTenantPolicy,
  maybeTriggerSimulatedFailure,
  NotFoundError,
  SandboxWriteCapError,
} from "@/dal/traces";
import { db } from "@/db";
import { hitlCheckpoints, sandboxTenants, spans, traces } from "@/db/schema";
import { redactPiiInValue } from "@/lib/guardrails";

const MAX_EDITED_PAYLOAD_BYTES = 16_384;
const MAX_EDITED_PAYLOAD_DEPTH = 6;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export class ConflictError extends Error {
  readonly status = 409;
  readonly code = "CONFLICT";
  constructor(message = "Checkpoint was already decided or modified by another operator.") {
    super(message);
    this.name = "ConflictError";
  }
}

export class PayloadValidationError extends Error {
  readonly status = 400;
  readonly code = "INVALID_PAYLOAD";
  constructor(message: string) {
    super(message);
    this.name = "PayloadValidationError";
  }
}

export interface HitlCheckpointDto {
  id: string;
  seq: number;
  traceId: string;
  spanId: string | null;
  sourceKind: string;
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

export function sanitizeEditedPayload(
  raw: Record<string, unknown> | null | undefined,
  redactPii: boolean
): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;

  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    throw new PayloadValidationError("Edited payload is not valid serializable JSON.");
  }

  if (Buffer.byteLength(serialized, "utf8") > MAX_EDITED_PAYLOAD_BYTES) {
    throw new PayloadValidationError("Edited payload exceeds 16 KB limit.");
  }

  function stripDangerous(value: unknown, depth: number): unknown {
    if (depth > MAX_EDITED_PAYLOAD_DEPTH) {
      throw new PayloadValidationError("Edited payload exceeds maximum nesting depth (6).");
    }
    if (Array.isArray(value)) {
      return value.map((item) => stripDangerous(item, depth + 1));
    }
    if (value && typeof value === "object") {
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (DANGEROUS_KEYS.has(k)) {
          throw new PayloadValidationError(`Disallowed key '${k}' in edited payload.`);
        }
        clean[k] = stripDangerous(v, depth + 1);
      }
      return clean;
    }
    return value;
  }

  const stripped = stripDangerous(raw, 0) as Record<string, unknown>;
  if (!redactPii) return stripped;
  return redactPiiInValue(stripped).sanitized as Record<string, unknown>;
}

// Strictly allowlists DTO fields — NEVER exposes callbackSecret or internal columns
function mapCheckpointRow(row: typeof hitlCheckpoints.$inferSelect): HitlCheckpointDto {
  return {
    id: row.id,
    seq: Number(row.seq),
    traceId: row.traceId,
    spanId: row.spanId,
    sourceKind: row.sourceKind,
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
  if (ctx.kind === "readonly_preview") return [];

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
      sql`${hitlCheckpoints.seq} DESC NULLS LAST`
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
  if (ctx.kind === "readonly_preview") return [];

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
    .orderBy(
      sql`${hitlCheckpoints.updatedAt} DESC NULLS LAST`,
      sql`${hitlCheckpoints.seq} DESC NULLS LAST`
    )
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
): Promise<{
  checkpoint: HitlCheckpointDto;
  resumedSpanId: string;
  callbackUrl: string | null;
  callbackSecret: string | null;
}> {
  assertCapability(ctx, "hitl:decide");
  if (ctx.kind === "readonly_preview") {
    throw new AuthorizationError("Read-only preview cannot decide HITL checkpoints.", 403);
  }
  await maybeTriggerSimulatedFailure(ctx);

  const tenantFilter =
    ctx.kind === "org"
      ? eq(hitlCheckpoints.orgId, ctx.orgId)
      : eq(hitlCheckpoints.sandboxId, ctx.sandboxId);

  const traceTenantFilter =
    ctx.kind === "org"
      ? eq(traces.orgId, ctx.orgId)
      : eq(traces.sandboxId, ctx.sandboxId);

  const policy = await getTenantPolicy(ctx);
  const safeEditedPayload =
    input.decision === "edit_approve"
      ? sanitizeEditedPayload(input.editedPayload, policy.piiRedactionEnabled)
      : null;

  const operatorLabel =
    ctx.kind === "org" ? `${ctx.userName} (${ctx.role})` : "Sandbox Operator";
  const decidedByUserId = ctx.kind === "org" ? ctx.userId : null;

  const txOutcome = await db.transaction(async (tx) => {
    // 1. Atomic sandbox write-count enforcement INSIDE transaction
    if (ctx.kind === "sandbox") {
      const sbUpdated = await tx
        .update(sandboxTenants)
        .set({
          writeCount: sql`${sandboxTenants.writeCount} + 1`,
        })
        .where(
          and(
            eq(sandboxTenants.id, ctx.sandboxId),
            sql`${sandboxTenants.writeCount} + 1 <= 250`
          )
        )
        .returning({ id: sandboxTenants.id });

      if (sbUpdated.length === 0) {
        throw new SandboxWriteCapError();
      }
    }

    const [existing] = await tx
      .select()
      .from(hitlCheckpoints)
      .where(and(eq(hitlCheckpoints.id, input.checkpointId), tenantFilter))
      .limit(1);

    if (!existing) {
      throw new NotFoundError("HITL checkpoint not found for this workspace.");
    }
    if (existing.state !== "PENDING_APPROVAL" || existing.version !== input.expectedVersion) {
      throw new ConflictError(
        `Checkpoint already transitioned to ${existing.state} (v${existing.version}).`
      );
    }

    // 2. Verify associated trace belongs to the SAME tenant and is NOT a shared fixture row
    const [traceRow] = await tx
      .select({ id: traces.id, latencyMs: traces.latencyMs, tokensOut: traces.tokensOut })
      .from(traces)
      .where(
        and(
          eq(traces.id, existing.traceId),
          eq(traces.isFixtureBase, false),
          traceTenantFilter
        )
      )
      .limit(1);

    if (!traceRow) {
      throw new NotFoundError("Associated workspace trace not found or immutable.");
    }

    const effectivePayload =
      input.decision === "edit_approve" && safeEditedPayload
        ? safeEditedPayload
        : existing.proposedPayload;

    const isDemoSimulation = existing.sourceKind !== "sdk";
    let executionResult: Record<string, unknown>;
    let resumedSpanName: string;
    let resumedSpanKind: "tool" | "hitl";

    if (input.decision === "reject") {
      const safeCapCents = Math.max(5_000, policy.hitlSpendThresholdCents - 5_000);
      const replanPayload =
        existing.toolName === "issue_refund"
          ? {
              ...existing.proposedPayload,
              amount_cents: Math.min(
                Number(existing.proposedPayload.amount_cents ?? safeCapCents),
                safeCapCents
              ),
              replan_mode: "bounded_policy_cap",
            }
          : {
              ...existing.proposedPayload,
              dry_run_only: true,
              replan_mode: "read_only_fallback",
            };

      executionResult = {
        mode: isDemoSimulation ? "sandbox_demo_simulation" : "external_sdk_decision",
        outcome: "rejected_and_replanned",
        retry_attempts: 1,
        operator_note: input.note?.trim() || "Rejected by operator — bounded policy retry executed.",
        replanned_payload: replanPayload,
        settlement_id: `${isDemoSimulation ? "demo_" : ""}rpl_${crypto.randomBytes(5).toString("hex")}`,
        resumed_at: new Date().toISOString(),
      };
      resumedSpanName = `hitl.bounded_retry:${existing.toolName}`;
      resumedSpanKind = "hitl";
    } else {
      executionResult = {
        mode: isDemoSimulation ? "sandbox_demo_simulation" : "external_sdk_decision",
        outcome: input.decision === "edit_approve" ? "edited_and_executed" : "approved_and_executed",
        tool: existing.toolName,
        executed_payload: effectivePayload,
        settlement_id: `${isDemoSimulation ? "demo_" : ""}exe_${crypto.randomBytes(5).toString("hex")}`,
        approved_by: operatorLabel,
        resumed_at: new Date().toISOString(),
      };
      resumedSpanName = `tool.${existing.toolName}:resumed`;
      resumedSpanKind = "tool";
    }

    const now = new Date();
    const [updatedCheckpoint] = await tx
      .update(hitlCheckpoints)
      .set({
        state: "COMPLETED",
        editedPayload: safeEditedPayload,
        decisionNote: input.note?.trim() || null,
        decidedByUserId,
        decidedByLabel: operatorLabel,
        decidedAt: now,
        updatedAt: now,
        executionResult,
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

    if (!updatedCheckpoint) {
      throw new ConflictError("Checkpoint was concurrently modified by another operator.");
    }

    const [rootSpan] = await tx
      .select({ id: spans.id })
      .from(spans)
      .where(and(eq(spans.traceId, traceRow.id), sql`${spans.parentSpanId} IS NULL`))
      .limit(1);

    const resumedSpanId = crypto.randomUUID();
    const synthSpanId = crypto.randomUUID();
    const baseOffset = Math.max(120, traceRow.latencyMs);
    const resumeDurationMs = input.decision === "reject" ? 185 : 94;
    const synthDurationMs = 112;

    await tx.insert(spans).values([
      {
        id: resumedSpanId,
        traceId: traceRow.id,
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
        traceId: traceRow.id,
        parentSpanId: rootSpan?.id ?? null,
        name: "llm.resume_synthesis",
        kind: "llm",
        status: "ok",
        startOffsetMs: baseOffset + resumeDurationMs,
        durationMs: synthDurationMs,
        tokensIn: 240,
        tokensOut: 88,
        costMicrocents: 510,
        attributesJson: {
          resumed_from_checkpoint_id: existing.id,
          finish_reason: "stop",
        },
      },
    ]);

    await tx
      .update(traces)
      .set({
        status: "ok",
        latencyMs: baseOffset + resumeDurationMs + synthDurationMs,
        tokensOut: traceRow.tokensOut + 88,
      })
      .where(
        and(
          eq(traces.id, traceRow.id),
          eq(traces.isFixtureBase, false),
          traceTenantFilter
        )
      );

    return {
      updatedCheckpoint,
      resumedSpanId,
      callbackUrl: existing.callbackUrl ?? null,
      callbackSecret: existing.callbackSecret ?? null,
    };
  });

  return {
    checkpoint: mapCheckpointRow(txOutcome.updatedCheckpoint),
    resumedSpanId: txOutcome.resumedSpanId,
    callbackUrl: txOutcome.callbackUrl,
    callbackSecret: txOutcome.callbackSecret,
  };
}