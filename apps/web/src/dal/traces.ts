import "server-only";
import crypto from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { assertCapability, AuthorizationError, type WorkspaceContext } from "@/dal/context";
import { fillRequestTrace, readWorkerReports, recordWorkerReports, type WorkerReport } from "@/dal/worker-reports";
import { db } from "@/db";
import { retryOnDeadlock } from "@/lib/deadlock";
import {
  guardrailPolicies,
  hitlCheckpoints,
  ingestIdempotencyKeys,
  member,
  orgBillingMeters,
  sandboxTenants,
  sandboxTraceOverrides,
  spans,
  traces,
} from "@/db/schema";
import {
  applyInlineGuardrails,
  estimateCostMicrocents,
  type GuardrailPolicyConfig,
} from "@/lib/guardrails";

export class QuotaExceededError extends Error {
  readonly status = 402;
  readonly code = "QUOTA_EXCEEDED";
  constructor(message = "Monthly trace quota reached. Upgrade your plan in /billing.") {
    super(message);
    this.name = "QuotaExceededError";
  }
}

export class SandboxWriteCapError extends Error {
  readonly status = 429;
  readonly code = "SANDBOX_WRITE_LIMIT";
  constructor(message = "Sandbox write limit (250 writes) reached. Sign in for persistent orgs.") {
    super(message);
    this.name = "SandboxWriteCapError";
  }
}

export class SimulatedFailureError extends Error {
  readonly status = 503;
  readonly code = "SIMULATED_SERVER_FAILURE";
  constructor() {
    super("Simulated server failure active (disable in Settings or Command Palette).");
    this.name = "SimulatedFailureError";
  }
}

export class NotFoundError extends Error {
  readonly status = 404;
  readonly code = "NOT_FOUND";
  constructor(message = "Resource not found.") {
    super(message);
    this.name = "NotFoundError";
  }
}

const spanAttributesSchema = z
  .record(z.string(), z.unknown())
  .default({})
  .refine((val) => Buffer.byteLength(JSON.stringify(val), "utf8") <= 16_384, {
    message: "Span attributes_json exceeds 16 KB limit.",
  });

export const ingestSpanSchema = z.object({
  id: z.string().uuid().optional(),
  parentSpanId: z.string().uuid().nullable().optional(),
  name: z.string().min(1).max(160),
  kind: z.enum(["llm", "tool", "guardrail", "retrieval", "hitl"]),
  status: z.enum(["ok", "error", "pending_approval", "blocked", "cached"]).default("ok"),
  startOffsetMs: z.number().int().min(0).max(3_600_000).default(0),
  durationMs: z.number().int().min(0).max(3_600_000).default(0),
  tokensIn: z.number().int().min(0).max(10_000_000).default(0),
  tokensOut: z.number().int().min(0).max(10_000_000).default(0),
  costMicrocents: z.number().int().min(0).max(1_000_000_000).default(0),
  attributes: spanAttributesSchema,
});

export const ingestTraceSchema = z.object({
  externalTraceId: z.string().min(1).max(128).optional(),
  serviceName: z.string().min(1).max(96),
  environment: z.enum(["production", "staging", "sandbox"]).default("production"),
  promptVersion: z.string().min(1).max(32).default("v15"),
  model: z.string().min(1).max(96),
  provider: z.enum(["google", "openai", "anthropic", "deterministic", "custom"]).default("custom"),
  status: z.enum(["ok", "error", "pending_approval", "blocked", "cached"]).default("ok"),
  guardrailHit: z
    .enum(["pii_redacted", "loop_broken", "spend_gate", "semantic_cache", "hitl_pause"])
    .nullable()
    .optional(),
  latencyMs: z.number().int().min(0).max(3_600_000),
  tokensIn: z.number().int().min(0).max(10_000_000).default(0),
  tokensOut: z.number().int().min(0).max(10_000_000).default(0),
  costMicrocents: z.number().int().min(0).max(1_000_000_000).optional(),
  confidenceBps: z.number().int().min(0).max(10_000).nullable().optional(),
  tags: z.array(z.string().min(1).max(48)).max(16).default([]),
  startedAt: z.string().datetime().optional(),
  /** The approved request this whole trace carried out. */
  checkpointId: z.string().uuid().optional(),
  spans: z.array(ingestSpanSchema).max(64).default([]),
});

export const ingestBatchPayloadSchema = z.union([
  z.object({
    traces: z.array(ingestTraceSchema).min(1).max(50),
  }),
  ingestTraceSchema.transform((single) => ({ traces: [single] })),
]);

export const traceQuerySchema = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  q: z.string().max(120).optional(),
  status: z.enum(["all", "ok", "error", "pending_approval", "blocked", "cached"]).default("all"),
  service: z.string().max(96).optional(),
  guardrail: z
    .enum(["all", "pii_redacted", "loop_broken", "spend_gate", "semantic_cache", "hitl_pause"])
    .default("all"),
  env: z.enum(["all", "production", "staging", "sandbox"]).default("all"),
  sort: z.enum(["started_at", "latency_ms", "cost_microcents"]).default("started_at"),
  dir: z.enum(["desc", "asc"]).default("desc"),
});

export type TraceQueryInput = z.infer<typeof traceQuerySchema>;

export interface TraceRowDto {
  id: string;
  externalTraceId: string;
  serviceName: string;
  environment: string;
  promptVersion: string;
  model: string;
  provider: string;
  status: string;
  guardrailHit: string | null;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  costMicrocents: number;
  confidenceBps: number | null;
  starred: boolean;
  reviewed: boolean;
  tags: string[];
  startedAt: string;
  isFixtureBase: boolean;
}

export interface SpanDto {
  id: string;
  traceId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  status: string;
  startOffsetMs: number;
  durationMs: number;
  tokensIn: number;
  tokensOut: number;
  costMicrocents: number;
  attributes: Record<string, unknown>;
}

export interface TracesPageDto {
  items: TraceRowDto[];
  nextCursor: string | null;
  totalEstimate: number;
  summary: {
    p95LatencyMs: number;
    totalCostMicrocents: number;
    guardrailHitRateBps: number;
    pendingHitlCount: number;
  };
}

const cursorPayloadSchema = z.object({
  sortVal: z.union([z.string(), z.number()]),
  id: z.string().uuid(),
});

function encodeCursor(sortVal: string | number, id: string): string {
  return Buffer.from(JSON.stringify({ sortVal, id }), "utf8").toString("base64url");
}

function decodeCursorForSort(
  raw: string | undefined,
  sort: "started_at" | "latency_ms" | "cost_microcents"
): { sortVal: string | number; id: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const res = cursorPayloadSchema.safeParse(parsed);
    if (!res.success) return null;

    if (sort === "started_at") {
      if (typeof res.data.sortVal !== "string") return null;
      const ms = Date.parse(res.data.sortVal);
      if (!Number.isFinite(ms)) return null;
      return { sortVal: new Date(ms).toISOString(), id: res.data.id };
    }

    const num = Number(res.data.sortVal);
    if (!Number.isFinite(num) || num < 0) return null;
    return { sortVal: Math.round(num), id: res.data.id };
  } catch {
    return null;
  }
}

export function sortSpansTopologically<
  T extends { id: string; parentSpanId: string | null }
>(items: T[]): T[] {
  const byId = new Map<string, T>();
  for (const item of items) {
    byId.set(item.id, item);
  }

  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: T[] = [];

  function visit(item: T) {
    if (visited.has(item.id)) return;
    if (visiting.has(item.id)) {
      item.parentSpanId = null;
      return;
    }
    visiting.add(item.id);
    if (item.parentSpanId) {
      const parent = byId.get(item.parentSpanId);
      if (parent && parent.id !== item.id) {
        if (visiting.has(parent.id)) {
          item.parentSpanId = null;
        } else {
          visit(parent);
        }
      } else {
        item.parentSpanId = null;
      }
    }
    visiting.delete(item.id);
    visited.add(item.id);
    ordered.push(item);
  }

  for (const item of items) {
    visit(item);
  }
  return ordered;
}

/**
 * Groups topologically sorted spans into depth levels (level 0 = roots, level 1 = children, etc.)
 * so each depth level can be bulk-inserted in a single SQL INSERT statement.
 */
export function groupSpansByTopologicalDepth<
  T extends { id: string; parentSpanId: string | null }
>(items: T[]): T[][] {
  const ordered = sortSpansTopologically(items);
  const depthById = new Map<string, number>();
  const levels: T[][] = [];

  for (const item of ordered) {
    const parentDepth = item.parentSpanId ? depthById.get(item.parentSpanId) : undefined;
    const depth = parentDepth !== undefined ? parentDepth + 1 : 0;
    depthById.set(item.id, depth);
    if (!levels[depth]) {
      levels[depth] = [];
    }
    levels[depth]!.push(item);
  }

  return levels.filter((lvl) => lvl && lvl.length > 0);
}

export async function getTenantPolicy(
  target:
    | { kind: "org"; orgId: string }
    | { kind: "sandbox"; sandboxId: string }
    | { kind: "readonly_preview" }
): Promise<GuardrailPolicyConfig> {
  if (target.kind === "readonly_preview") {
    return {
      semanticCacheEnabled: true,
      piiRedactionEnabled: true,
      loopBreakerEnabled: true,
      hitlSpendThresholdCents: 50_000,
      hitlMinConfidenceBps: 8200,
      simFailureMode: false,
    };
  }

  const [row] = await db
    .select()
    .from(guardrailPolicies)
    .where(
      target.kind === "org"
        ? eq(guardrailPolicies.orgId, target.orgId)
        : eq(guardrailPolicies.sandboxId, target.sandboxId)
    )
    .limit(1);

  if (!row) {
    return {
      semanticCacheEnabled: true,
      piiRedactionEnabled: true,
      loopBreakerEnabled: true,
      hitlSpendThresholdCents: 50_000,
      hitlMinConfidenceBps: 8200,
      simFailureMode: false,
    };
  }

  return {
    semanticCacheEnabled: row.semanticCacheEnabled,
    piiRedactionEnabled: row.piiRedactionEnabled,
    loopBreakerEnabled: row.loopBreakerEnabled,
    hitlSpendThresholdCents: row.hitlSpendThresholdCents,
    hitlMinConfidenceBps: row.hitlMinConfidenceBps,
    simFailureMode: row.simFailureMode,
  };
}

export async function maybeTriggerSimulatedFailure(ctx: WorkspaceContext): Promise<void> {
  const policy = await getTenantPolicy(ctx);
  if (policy.simFailureMode) {
    await new Promise((resolve) => setTimeout(resolve, 220));
    throw new SimulatedFailureError();
  }
}

export async function incrementSandboxWriteCount(sandboxId: string, delta = 1): Promise<void> {
  if (delta <= 0) return;
  const updated = await db
    .update(sandboxTenants)
    .set({
      writeCount: sql`${sandboxTenants.writeCount} + ${delta}`,
    })
    .where(
      and(
        eq(sandboxTenants.id, sandboxId),
        sql`${sandboxTenants.writeCount} + ${delta} <= 250`
      )
    )
    .returning({ id: sandboxTenants.id });

  if (updated.length === 0) {
    throw new SandboxWriteCapError();
  }
}

export async function reserveOrgTraceQuota(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0], orgId: string, count: number
) {
        const meterUpdated = await tx
          .update(orgBillingMeters)
          .set({
            periodStart: sql`CASE WHEN ${orgBillingMeters.periodEnd} <= now() THEN now() ELSE ${orgBillingMeters.periodStart} END`,
            periodEnd: sql`CASE WHEN ${orgBillingMeters.periodEnd} <= now() THEN now() + interval '30 days' ELSE ${orgBillingMeters.periodEnd} END`,
            tracesUsedPeriod: sql`CASE WHEN ${orgBillingMeters.periodEnd} <= now() THEN ${count} ELSE ${orgBillingMeters.tracesUsedPeriod} + ${count} END`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(orgBillingMeters.orgId, orgId),
              sql`(CASE WHEN ${orgBillingMeters.periodEnd} <= now() THEN ${count} ELSE ${orgBillingMeters.tracesUsedPeriod} + ${count} END) <= ${orgBillingMeters.monthlyTraceLimit}`
            )
          )
          .returning({ orgId: orgBillingMeters.orgId });

        if (meterUpdated.length === 0) {
          throw new QuotaExceededError();
        }
}

export async function ingestTraceBatch(params: {
  target: { kind: "org"; orgId: string } | { kind: "sandbox"; sandboxId: string };
  rawPayload: unknown;
  idempotencyKey?: string | null;
  incremental?: boolean;
}): Promise<{
  insertedCount: number;
  deduplicated: boolean;
  traceIds: string[];
  externalTraceIds: string[];
  redactionsApplied: number;
  loopsBlocked: number;
  linkedCheckpointIds: string[];
  primaryServiceName: string;
  polarExternalCustomerId: string | null;
}> {
  const parsed = ingestBatchPayloadSchema.safeParse(params.rawPayload);
  if (!parsed.success) {
    throw new AuthorizationError(
      `Invalid trace payload: ${JSON.stringify(z.flattenError(parsed.error).fieldErrors)}`,
      400,
      "VALIDATION_ERROR"
    );
  }

  const policy = await getTenantPolicy(params.target);
  const incoming = parsed.data.traces;
  let redactionsApplied = 0;
  let loopsBlocked = 0;

  const processed = incoming.map((item) => {
    const extId = item.externalTraceId ?? `tr_ing_${crypto.randomBytes(8).toString("hex")}`;
    const computedCost =
      item.costMicrocents ?? estimateCostMicrocents(item.model, item.tokensIn, item.tokensOut);

    const guarded = applyInlineGuardrails(
      {
        externalTraceId: extId,
        serviceName: item.serviceName,
        environment: item.environment,
        promptVersion: item.promptVersion,
        model: item.model,
        provider: item.provider,
        status: item.status,
        guardrailHit: item.guardrailHit ?? null,
        latencyMs: item.latencyMs,
        tokensIn: item.tokensIn,
        tokensOut: item.tokensOut,
        costMicrocents: computedCost,
        confidenceBps: item.confidenceBps ?? null,
        tags: item.tags,
        startedAt: item.startedAt ? new Date(item.startedAt) : new Date(),
        spans: item.spans,
      },
      policy
    );

    redactionsApplied += guarded.redactionCount;
    if (guarded.loopBroken) loopsBlocked += 1;
    return guarded.trace;
  });

  const cleanIdemKey = params.idempotencyKey?.trim().slice(0, 128) || null;

  const txResult = await retryOnDeadlock(() => db.transaction(async (tx) => {
    let idemRecordId: string | null = null;

    if (cleanIdemKey) {
      const claimed = await tx
        .insert(ingestIdempotencyKeys)
        .values({
          orgId: params.target.kind === "org" ? params.target.orgId : null,
          sandboxId: params.target.kind === "sandbox" ? params.target.sandboxId : null,
          idempotencyKey: cleanIdemKey,
        })
        .onConflictDoNothing()
        .returning({ id: ingestIdempotencyKeys.id });

      if (claimed.length === 0) {
        const [existing] = await tx
          .select({ responseJson: ingestIdempotencyKeys.responseJson })
          .from(ingestIdempotencyKeys)
          .where(
            and(
              params.target.kind === "org"
                ? eq(ingestIdempotencyKeys.orgId, params.target.orgId)
                : eq(ingestIdempotencyKeys.sandboxId, params.target.sandboxId),
              eq(ingestIdempotencyKeys.idempotencyKey, cleanIdemKey)
            )
          )
          .limit(1);

        const cached = existing?.responseJson;
        return {
          deduplicated: true,
          traceIds: cached?.traceIds ?? [],
          externalTraceIds: cached?.externalTraceIds ?? [],
          redactionsApplied: cached?.redactionsApplied ?? 0,
          loopsBlocked: cached?.loopsBlocked ?? 0,
          linkedCheckpointIds: cached?.linkedCheckpointIds ?? [],
        };
      }

      idemRecordId = claimed[0]!.id;
    }

    let newTraceCount = 0;
    const traceIds: string[] = [];
    const externalTraceIds: string[] = [];
    const workerReports: WorkerReport[] = [];

    for (const [index, item] of processed.entries()) {
      const inserted = await tx
        .insert(traces)
        .values({
          orgId: params.target.kind === "org" ? params.target.orgId : null,
          sandboxId: params.target.kind === "sandbox" ? params.target.sandboxId : null,
          isFixtureBase: false,
          externalTraceId: item.externalTraceId,
          idempotencyKey: cleanIdemKey,
          serviceName: item.serviceName,
          environment: item.environment,
          promptVersion: item.promptVersion,
          model: item.model,
          provider: item.provider,
          status: item.status,
          guardrailHit: item.guardrailHit,
          latencyMs: item.latencyMs,
          tokensIn: item.tokensIn,
          tokensOut: item.tokensOut,
          costMicrocents: item.costMicrocents,
          confidenceBps: item.confidenceBps,
          starred: false,
          reviewed: false,
          tags: item.tags,
          startedAt: item.startedAt,
        })
        .onConflictDoNothing()
        .returning({ id: traces.id, externalTraceId: traces.externalTraceId });

      let insertedTrace = inserted[0];
      if (insertedTrace) newTraceCount += 1;
      let namedCheckpointId = incoming[index]!.checkpointId;
      if (!insertedTrace && !params.incremental) {
        const filled = await fillRequestTrace(tx, params.target, item);
        if (filled) {
          insertedTrace = filled;
          namedCheckpointId ??= filled.checkpointId;
        }
      }
      if (!insertedTrace && params.incremental) {
        const [existing] = await tx.select({ id: traces.id, externalTraceId: traces.externalTraceId })
          .from(traces).where(and(
            params.target.kind === "org" ? eq(traces.orgId, params.target.orgId) : eq(traces.sandboxId, params.target.sandboxId),
            eq(traces.isFixtureBase, false), eq(traces.externalTraceId, item.externalTraceId)
          )).limit(1).for("no key update");
        insertedTrace = existing;
      }
      if (!insertedTrace) continue;
      workerReports.push(
        ...readWorkerReports({
          traceId: insertedTrace.id,
          traceStatus: item.status,
          checkpointId: namedCheckpointId,
          spans: incoming[index]!.spans,
        })
      );
      if (params.incremental) {
        await tx.select({ id: traces.id }).from(traces).where(eq(traces.id, insertedTrace.id)).for("no key update");
        for (const source of item.spans) {
          if (!source.id) throw new Error("Incremental spans require stable source identity.");
          await tx.insert(spans).values({
            traceId: insertedTrace.id, sourceSpanId: source.id,
            sourceParentSpanId: source.parentSpanId ?? null, parentSpanId: null,
            name: source.name, kind: source.kind, status: source.status,
            startOffsetMs: source.startOffsetMs, durationMs: source.durationMs,
            tokensIn: source.tokensIn, tokensOut: source.tokensOut, costMicrocents: source.costMicrocents,
            attributesJson: source.attributes,
            createdAt: new Date(item.startedAt.getTime() + source.startOffsetMs),
          }).onConflictDoNothing({ target: [spans.traceId, spans.sourceSpanId] });
        }
        // Reconcile late parents within the same trace; source IDs cannot link tenants.
        await tx.execute(sql`UPDATE spans child SET parent_span_id = parent.id
          FROM spans parent WHERE child.trace_id = ${insertedTrace.id}::uuid
          AND parent.trace_id = child.trace_id AND parent.source_span_id = child.source_parent_span_id
          AND child.id <> parent.id`);
        await tx.execute(sql`WITH totals AS (
          SELECT min(created_at) AS started_at,
            max(created_at + duration_ms * interval '1 millisecond') AS ended_at,
            sum(tokens_in)::integer AS tokens_in, sum(tokens_out)::integer AS tokens_out,
            sum(cost_microcents)::integer AS cost, bool_or(status = 'error') AS has_error
          FROM spans WHERE trace_id = ${insertedTrace.id}::uuid
        ) UPDATE traces SET started_at = totals.started_at,
          latency_ms = greatest(1, extract(epoch FROM (totals.ended_at - totals.started_at)) * 1000)::integer,
          tokens_in = totals.tokens_in, tokens_out = totals.tokens_out, cost_microcents = totals.cost,
          status = CASE WHEN totals.has_error THEN 'error' ELSE ${item.status} END
          FROM totals WHERE traces.id = ${insertedTrace.id}::uuid`);
        await tx.execute(sql`UPDATE spans SET start_offset_ms = greatest(0,
          extract(epoch FROM (spans.created_at - traces.started_at)) * 1000)::integer
          FROM traces WHERE spans.trace_id = traces.id AND traces.id = ${insertedTrace.id}::uuid`);
        traceIds.push(insertedTrace.id);
        externalTraceIds.push(insertedTrace.externalTraceId);
        continue;
      }

      traceIds.push(insertedTrace.id);
      externalTraceIds.push(insertedTrace.externalTraceId);

      const idMap = new Map<string, string>();
      const preparedSpans =
        item.spans.length > 0
          ? item.spans
          : [
              {
                name: `${item.serviceName}.execute`,
                kind: "llm" as const,
                status: item.status,
                startOffsetMs: 0,
                durationMs: item.latencyMs,
                tokensIn: item.tokensIn,
                tokensOut: item.tokensOut,
                costMicrocents: item.costMicrocents,
                attributes: { model: item.model, provider: item.provider },
              },
            ];

      for (const s of preparedSpans) {
        const freshId = crypto.randomUUID();
        if (s.id) idMap.set(s.id, freshId);
      }

      const mappedRows: Array<
        typeof spans.$inferInsert & { id: string; parentSpanId: string | null }
      > = preparedSpans.map((s) => {
        const spanId = (s.id ? idMap.get(s.id) : undefined) ?? crypto.randomUUID();
        const mappedParent = s.parentSpanId ? (idMap.get(s.parentSpanId) ?? null) : null;
        return {
          id: spanId,
          traceId: insertedTrace.id,
          parentSpanId: mappedParent,
          name: s.name,
          kind: s.kind,
          status: s.status,
          startOffsetMs: s.startOffsetMs,
          durationMs: s.durationMs,
          tokensIn: s.tokensIn,
          tokensOut: s.tokensOut,
          costMicrocents: s.costMicrocents,
          attributesJson: s.attributes,
          createdAt: item.startedAt,
        };
      });

      const depthLevels = groupSpansByTopologicalDepth(mappedRows);
      for (const levelRows of depthLevels) {
        await tx.insert(spans).values(levelRows);
      }
    }

    const actualInserted = newTraceCount;

    if (actualInserted > 0) {
      if (params.target.kind === "org") {
        await reserveOrgTraceQuota(tx, params.target.orgId, actualInserted);
      } else {
        const sbUpdated = await tx
          .update(sandboxTenants)
          .set({
            writeCount: sql`${sandboxTenants.writeCount} + ${actualInserted}`,
          })
          .where(
            and(
              eq(sandboxTenants.id, params.target.sandboxId),
              sql`${sandboxTenants.writeCount} + ${actualInserted} <= 250`
            )
          )
          .returning({ id: sandboxTenants.id });

        if (sbUpdated.length === 0) {
          throw new SandboxWriteCapError();
        }
      }
    }

    const linkedCheckpointIds = await recordWorkerReports(tx, params.target, workerReports);

    if (idemRecordId) {
      await tx
        .update(ingestIdempotencyKeys)
        .set({
          responseJson: {
            traceIds,
            externalTraceIds,
            redactionsApplied,
            loopsBlocked,
            linkedCheckpointIds,
          },
        })
        .where(eq(ingestIdempotencyKeys.id, idemRecordId));
    }

    return {
      deduplicated: false,
      newTraceCount,
      traceIds,
      externalTraceIds,
      redactionsApplied,
      loopsBlocked,
      linkedCheckpointIds,
    };
  }));

  let polarExternalCustomerId: string | null = null;
  if (params.target.kind === "org" && !txResult.deduplicated && (txResult.newTraceCount ?? 0) > 0) {
    const [ownerRow] = await db
      .select({ userId: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, params.target.orgId), eq(member.role, "owner")))
      .limit(1);
    polarExternalCustomerId = ownerRow?.userId ?? null;
  }

  return {
    insertedCount: txResult.deduplicated ? 0 : (txResult.newTraceCount ?? 0),
    deduplicated: txResult.deduplicated,
    traceIds: txResult.traceIds,
    externalTraceIds: txResult.externalTraceIds,
    redactionsApplied: txResult.redactionsApplied,
    loopsBlocked: txResult.loopsBlocked,
    linkedCheckpointIds: txResult.linkedCheckpointIds,
    primaryServiceName: processed[0]?.serviceName ?? "unknown",
    polarExternalCustomerId,
  };
}

type RawLedgerRow = {
  id: string;
  external_trace_id: string;
  service_name: string;
  environment: string;
  prompt_version: string;
  model: string;
  provider: string;
  status: string;
  guardrail_hit: string | null;
  latency_ms: number;
  tokens_in: number;
  tokens_out: number;
  cost_microcents: number;
  confidence_bps: number | null;
  starred: boolean;
  reviewed: boolean;
  tags: string[];
  started_at: Date | string;
  is_fixture_base: boolean;
};

/**
 * Explicitly specifies DESC NULLS LAST to match Drizzle's generated PostgreSQL B-tree index order.
 */
function buildOrderBySql(
  alias: "t" | "p",
  sort: "started_at" | "latency_ms" | "cost_microcents",
  dir: "desc" | "asc"
) {
  if (alias === "t") {
    if (sort === "started_at") {
      return dir === "desc"
        ? sql`t.started_at DESC NULLS LAST, t.id DESC NULLS LAST`
        : sql`t.started_at ASC, t.id ASC`;
    }
    if (sort === "latency_ms") {
      return dir === "desc"
        ? sql`t.latency_ms DESC NULLS LAST, t.id DESC NULLS LAST`
        : sql`t.latency_ms ASC, t.id ASC`;
    }
    return dir === "desc"
      ? sql`t.cost_microcents DESC NULLS LAST, t.id DESC NULLS LAST`
      : sql`t.cost_microcents ASC, t.id ASC`;
  }

  if (sort === "started_at") {
    return dir === "desc"
      ? sql`p.started_at DESC NULLS LAST, p.id DESC NULLS LAST`
      : sql`p.started_at ASC, p.id ASC`;
  }
  if (sort === "latency_ms") {
    return dir === "desc"
      ? sql`p.latency_ms DESC NULLS LAST, p.id DESC NULLS LAST`
      : sql`p.latency_ms ASC, p.id ASC`;
  }
  return dir === "desc"
    ? sql`p.cost_microcents DESC NULLS LAST, p.id DESC NULLS LAST`
    : sql`p.cost_microcents ASC, p.id ASC`;
}

export async function queryTracesPage(
  ctx: WorkspaceContext,
  rawInput: Partial<TraceQueryInput>
): Promise<TracesPageDto> {
  assertCapability(ctx, "trace:read");
  const parsed = traceQuerySchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AuthorizationError(
      `Invalid trace query parameters: ${JSON.stringify(z.flattenError(parsed.error).fieldErrors)}`,
      400,
      "INVALID_QUERY"
    );
  }

  const params = parsed.data;
  const decodedCursor = decodeCursorForSort(params.cursor, params.sort);
  if (params.cursor && !decodedCursor) {
    throw new AuthorizationError("Invalid pagination cursor.", 400, "INVALID_CURSOR");
  }
  const fetchLimit = params.limit + 1;

  const filterClauses: ReturnType<typeof sql>[] = [];

  if (params.status !== "all") {
    filterClauses.push(sql`t.status = ${params.status}`);
  }
  if (params.service && params.service !== "all") {
    filterClauses.push(sql`t.service_name = ${params.service}`);
  }
  if (params.guardrail !== "all") {
    filterClauses.push(sql`t.guardrail_hit = ${params.guardrail}`);
  }
  if (params.env !== "all") {
    filterClauses.push(sql`t.environment = ${params.env}`);
  }
  if (params.q && params.q.trim().length > 0) {
    const pattern = `%${params.q.trim()}%`;
    filterClauses.push(
      sql`(t.external_trace_id ILIKE ${pattern} OR t.service_name ILIKE ${pattern} OR t.model ILIKE ${pattern})`
    );
  }

  const baseFilterSql =
    filterClauses.length > 0 ? sql.join(filterClauses, sql` AND `) : sql`TRUE`;

  let cursorSql = sql`TRUE`;
  if (decodedCursor) {
    if (params.sort === "started_at") {
      const ts = String(decodedCursor.sortVal);
      cursorSql =
        params.dir === "desc"
          ? sql`(t.started_at, t.id) < (${ts}::timestamptz, ${decodedCursor.id}::uuid)`
          : sql`(t.started_at, t.id) > (${ts}::timestamptz, ${decodedCursor.id}::uuid)`;
    } else if (params.sort === "latency_ms") {
      const val = Number(decodedCursor.sortVal);
      cursorSql =
        params.dir === "desc"
          ? sql`(t.latency_ms, t.id) < (${val}::int, ${decodedCursor.id}::uuid)`
          : sql`(t.latency_ms, t.id) > (${val}::int, ${decodedCursor.id}::uuid)`;
    } else {
      const val = Number(decodedCursor.sortVal);
      cursorSql =
        params.dir === "desc"
          ? sql`(t.cost_microcents, t.id) < (${val}::int, ${decodedCursor.id}::uuid)`
          : sql`(t.cost_microcents, t.id) > (${val}::int, ${decodedCursor.id}::uuid)`;
    }
  }

  const orderByT = buildOrderBySql("t", params.sort, params.dir);
  const orderByP = buildOrderBySql("p", params.sort, params.dir);

  const pageQuery =
    ctx.kind === "org"
      ? sql`
          SELECT
            t.id, t.external_trace_id, t.service_name, t.environment, t.prompt_version,
            t.model, t.provider, t.status, t.guardrail_hit, t.latency_ms, t.tokens_in,
            t.tokens_out, t.cost_microcents, t.confidence_bps, t.starred, t.reviewed,
            t.tags, t.started_at, t.is_fixture_base
          FROM traces t
          WHERE t.org_id = ${ctx.orgId}
            AND ${baseFilterSql}
            AND ${cursorSql}
          ORDER BY ${orderByT}
          LIMIT ${fetchLimit}
        `
      : ctx.kind === "readonly_preview"
        ? sql`
            SELECT
              t.id, t.external_trace_id, t.service_name, t.environment, t.prompt_version,
              t.model, t.provider, t.status, t.guardrail_hit, t.latency_ms, t.tokens_in,
              t.tokens_out, t.cost_microcents, t.confidence_bps, t.starred, t.reviewed,
              t.tags, t.started_at, t.is_fixture_base
            FROM traces t
            WHERE t.is_fixture_base = true
              AND ${baseFilterSql}
              AND ${cursorSql}
            ORDER BY ${orderByT}
            LIMIT ${fetchLimit}
          `
        : sql`
            WITH top_candidates AS (
              (
                SELECT
                  t.id, t.external_trace_id, t.service_name, t.environment, t.prompt_version,
                  t.model, t.provider, t.status, t.guardrail_hit, t.latency_ms, t.tokens_in,
                  t.tokens_out, t.cost_microcents, t.confidence_bps, t.starred, t.reviewed,
                  t.tags, t.started_at, t.is_fixture_base
                FROM traces t
                WHERE t.sandbox_id = ${ctx.sandboxId}::uuid
                  AND ${baseFilterSql}
                  AND ${cursorSql}
                ORDER BY ${orderByT}
                LIMIT ${fetchLimit}
              )
              UNION ALL
              (
                SELECT
                  t.id, t.external_trace_id, t.service_name, t.environment, t.prompt_version,
                  t.model, t.provider, t.status, t.guardrail_hit, t.latency_ms, t.tokens_in,
                  t.tokens_out, t.cost_microcents, t.confidence_bps, t.starred, t.reviewed,
                  t.tags, t.started_at, t.is_fixture_base
                FROM traces t
                WHERE t.is_fixture_base = true
                  AND ${baseFilterSql}
                  AND ${cursorSql}
                  AND NOT EXISTS (
                    SELECT 1
                    FROM sandbox_trace_overrides o
                    WHERE o.sandbox_id = ${ctx.sandboxId}::uuid
                      AND o.trace_id = t.id
                      AND o.deleted = true
                  )
                ORDER BY ${orderByT}
                LIMIT ${fetchLimit}
              )
            ),
            page_rows AS (
              SELECT *
              FROM top_candidates t
              ORDER BY ${orderByT}
              LIMIT ${fetchLimit}
            )
            SELECT
              p.id, p.external_trace_id, p.service_name, p.environment, p.prompt_version,
              p.model, p.provider, p.status, p.guardrail_hit, p.latency_ms, p.tokens_in,
              p.tokens_out, p.cost_microcents, p.confidence_bps,
              CASE WHEN p.is_fixture_base THEN COALESCE(o.starred, p.starred) ELSE p.starred END AS starred,
              CASE WHEN p.is_fixture_base THEN COALESCE(o.reviewed, p.reviewed) ELSE p.reviewed END AS reviewed,
              p.tags, p.started_at, p.is_fixture_base
            FROM page_rows p
            LEFT JOIN sandbox_trace_overrides o
              ON p.is_fixture_base = true
              AND o.sandbox_id = ${ctx.sandboxId}::uuid
              AND o.trace_id = p.id
            ORDER BY ${orderByP}
          `;

  const statsQuery =
    ctx.kind === "org"
      ? sql`
          SELECT
            count(*)::int AS total_count,
            COALESCE(percentile_disc(0.95) WITHIN GROUP (ORDER BY t.latency_ms), 0)::int AS p95_latency_ms,
            COALESCE(sum(t.cost_microcents), 0)::bigint AS total_cost_microcents,
            count(*) FILTER (WHERE t.guardrail_hit IS NOT NULL)::int AS guardrail_hits
          FROM traces t
          WHERE t.org_id = ${ctx.orgId} AND ${baseFilterSql}
        `
      : ctx.kind === "readonly_preview"
        ? sql`
            SELECT
              count(*)::int AS total_count,
              COALESCE(percentile_disc(0.95) WITHIN GROUP (ORDER BY t.latency_ms), 0)::int AS p95_latency_ms,
              COALESCE(sum(t.cost_microcents), 0)::bigint AS total_cost_microcents,
              count(*) FILTER (WHERE t.guardrail_hit IS NOT NULL)::int AS guardrail_hits
            FROM traces t
            WHERE t.is_fixture_base = true AND ${baseFilterSql}
          `
        : sql`
            WITH scoped AS (
              SELECT t.latency_ms, t.cost_microcents, t.guardrail_hit
              FROM traces t
              WHERE t.sandbox_id = ${ctx.sandboxId}::uuid AND ${baseFilterSql}
              UNION ALL
              SELECT t.latency_ms, t.cost_microcents, t.guardrail_hit
              FROM traces t
              WHERE t.is_fixture_base = true
                AND ${baseFilterSql}
                AND NOT EXISTS (
                  SELECT 1
                  FROM sandbox_trace_overrides o
                  WHERE o.sandbox_id = ${ctx.sandboxId}::uuid
                    AND o.trace_id = t.id
                    AND o.deleted = true
                )
            )
            SELECT
              count(*)::int AS total_count,
              COALESCE(percentile_disc(0.95) WITHIN GROUP (ORDER BY latency_ms), 0)::int AS p95_latency_ms,
              COALESCE(sum(cost_microcents), 0)::bigint AS total_cost_microcents,
              count(*) FILTER (WHERE guardrail_hit IS NOT NULL)::int AS guardrail_hits
            FROM scoped
          `;

  const [rowsResult, statsResult, pendingHitlResult] = await Promise.all([
    db.execute<RawLedgerRow>(pageQuery),
    decodedCursor
      ? Promise.resolve({
          rows: [] as Array<{
            total_count: number;
            p95_latency_ms: number | null;
            total_cost_microcents: string | number | null;
            guardrail_hits: number;
          }>,
        })
      : db.execute<{
          total_count: number;
          p95_latency_ms: number | null;
          total_cost_microcents: string | number | null;
          guardrail_hits: number;
        }>(statsQuery),
    decodedCursor || ctx.kind === "readonly_preview"
      ? Promise.resolve([{ count: 0 }])
      : db
          .select({ count: sql<number>`count(*)::int` })
          .from(hitlCheckpoints)
          .where(
            and(
              ctx.kind === "org"
                ? eq(hitlCheckpoints.orgId, ctx.orgId)
                : eq(hitlCheckpoints.sandboxId, ctx.sandboxId),
              eq(hitlCheckpoints.state, "PENDING_APPROVAL")
            )
          ),
  ]);

  const rawRows = rowsResult.rows;
  const hasMore = rawRows.length > params.limit;
  const slice = hasMore ? rawRows.slice(0, params.limit) : rawRows;

  const items: TraceRowDto[] = slice.map((r) => ({
    id: r.id,
    externalTraceId: r.external_trace_id,
    serviceName: r.service_name,
    environment: r.environment,
    promptVersion: r.prompt_version,
    model: r.model,
    provider: r.provider,
    status: r.status,
    guardrailHit: r.guardrail_hit,
    latencyMs: Number(r.latency_ms),
    tokensIn: Number(r.tokens_in),
    tokensOut: Number(r.tokens_out),
    costMicrocents: Number(r.cost_microcents),
    confidenceBps: r.confidence_bps === null ? null : Number(r.confidence_bps),
    starred: Boolean(r.starred),
    reviewed: Boolean(r.reviewed),
    tags: Array.isArray(r.tags) ? r.tags : [],
    startedAt: r.started_at instanceof Date ? r.started_at.toISOString() : String(r.started_at),
    isFixtureBase: Boolean(r.is_fixture_base),
  }));

  let nextCursor: string | null = null;
  if (hasMore && items.length > 0) {
    const last = items[items.length - 1]!;
    const sortVal =
      params.sort === "started_at"
        ? last.startedAt
        : params.sort === "latency_ms"
          ? last.latencyMs
          : last.costMicrocents;
    nextCursor = encodeCursor(sortVal, last.id);
  }

  const statRow = statsResult.rows[0];
  const totalEstimate = Number(statRow?.total_count ?? 0);
  const guardrailHits = Number(statRow?.guardrail_hits ?? 0);

  return {
    items,
    nextCursor,
    totalEstimate,
    summary: {
      p95LatencyMs: Number(statRow?.p95_latency_ms ?? 0),
      totalCostMicrocents: Number(statRow?.total_cost_microcents ?? 0),
      guardrailHitRateBps:
        totalEstimate > 0 ? Math.round((guardrailHits / totalEstimate) * 10_000) : 0,
      pendingHitlCount: pendingHitlResult[0]?.count ?? 0,
    },
  };
}

export async function getTraceWithSpans(
  ctx: WorkspaceContext,
  traceId: string
): Promise<{ trace: TraceRowDto; spans: SpanDto[] } | null> {
  assertCapability(ctx, "trace:read");
  if (!z.string().uuid().safeParse(traceId).success) {
    return null;
  }

  const [traceRow] = await db
    .select()
    .from(traces)
    .where(eq(traces.id, traceId))
    .limit(1);

  if (!traceRow) {
    return null;
  }

  let starred = traceRow.starred;
  let reviewed = traceRow.reviewed;

  if (ctx.kind === "org") {
    if (traceRow.orgId !== ctx.orgId) {
      return null;
    }
  } else if (ctx.kind === "readonly_preview") {
    if (!traceRow.isFixtureBase) {
      return null;
    }
  } else {
    const isOwnSandboxTrace = traceRow.sandboxId === ctx.sandboxId;
    if (!isOwnSandboxTrace && !traceRow.isFixtureBase) {
      return null;
    }
    if (traceRow.isFixtureBase) {
      const [override] = await db
        .select()
        .from(sandboxTraceOverrides)
        .where(
          and(
            eq(sandboxTraceOverrides.sandboxId, ctx.sandboxId),
            eq(sandboxTraceOverrides.traceId, traceRow.id)
          )
        )
        .limit(1);
      if (override?.deleted) {
        return null;
      }
      if (override?.starred !== null && override?.starred !== undefined) {
        starred = override.starred;
      }
      if (override?.reviewed !== null && override?.reviewed !== undefined) {
        reviewed = override.reviewed;
      }
    }
  }

  const spanRows = await db
    .select()
    .from(spans)
    .where(eq(spans.traceId, traceRow.id))
    .orderBy(asc(spans.startOffsetMs), asc(spans.createdAt));

  return {
    trace: {
      id: traceRow.id,
      externalTraceId: traceRow.externalTraceId,
      serviceName: traceRow.serviceName,
      environment: traceRow.environment,
      promptVersion: traceRow.promptVersion,
      model: traceRow.model,
      provider: traceRow.provider,
      status: traceRow.status,
      guardrailHit: traceRow.guardrailHit,
      latencyMs: traceRow.latencyMs,
      tokensIn: traceRow.tokensIn,
      tokensOut: traceRow.tokensOut,
      costMicrocents: traceRow.costMicrocents,
      confidenceBps: traceRow.confidenceBps,
      starred,
      reviewed,
      tags: traceRow.tags,
      startedAt: traceRow.startedAt.toISOString(),
      isFixtureBase: traceRow.isFixtureBase,
    },
    spans: spanRows.map((s) => ({
      id: s.id,
      traceId: s.traceId,
      parentSpanId: s.parentSpanId,
      name: s.name,
      kind: s.kind,
      status: s.status,
      startOffsetMs: s.startOffsetMs,
      durationMs: s.durationMs,
      tokensIn: s.tokensIn,
      tokensOut: s.tokensOut,
      costMicrocents: s.costMicrocents,
      attributes: s.attributesJson,
    })),
  };
}

export async function mutateTraceFlag(
  ctx: WorkspaceContext,
  input: { traceId: string; field: "starred" | "reviewed"; value: boolean }
): Promise<{ traceId: string; field: "starred" | "reviewed"; value: boolean }> {
  assertCapability(ctx, "trace:annotate");
  if (ctx.kind === "readonly_preview") {
    throw new AuthorizationError("Read-only preview cannot mutate traces.", 403);
  }
  await maybeTriggerSimulatedFailure(ctx);

  const [target] = await db
    .select({
      id: traces.id,
      orgId: traces.orgId,
      sandboxId: traces.sandboxId,
      isFixtureBase: traces.isFixtureBase,
    })
    .from(traces)
    .where(eq(traces.id, input.traceId))
    .limit(1);

  if (!target) {
    throw new NotFoundError("Trace not found.");
  }

  if (ctx.kind === "org") {
    if (target.orgId !== ctx.orgId) {
      throw new NotFoundError("Trace not found in active organization.");
    }
    await db
      .update(traces)
      .set(input.field === "starred" ? { starred: input.value } : { reviewed: input.value })
      .where(and(eq(traces.id, target.id), eq(traces.orgId, ctx.orgId)));
    return input;
  }

  if (target.isFixtureBase) {
    await incrementSandboxWriteCount(ctx.sandboxId, 1);
    await db
      .insert(sandboxTraceOverrides)
      .values({
        sandboxId: ctx.sandboxId,
        traceId: target.id,
        ...(input.field === "starred" ? { starred: input.value } : { reviewed: input.value }),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [sandboxTraceOverrides.sandboxId, sandboxTraceOverrides.traceId],
        set: {
          ...(input.field === "starred" ? { starred: input.value } : { reviewed: input.value }),
          updatedAt: new Date(),
        },
      });
    return input;
  }

  if (target.sandboxId !== ctx.sandboxId) {
    throw new NotFoundError("Trace does not belong to your sandbox.");
  }

  await incrementSandboxWriteCount(ctx.sandboxId, 1);
  await db
    .update(traces)
    .set(input.field === "starred" ? { starred: input.value } : { reviewed: input.value })
    .where(and(eq(traces.id, target.id), eq(traces.sandboxId, ctx.sandboxId)));

  return input;
}