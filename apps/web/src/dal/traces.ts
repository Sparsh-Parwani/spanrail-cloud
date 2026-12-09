import "server-only";
import crypto from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { assertCapability, AuthorizationError, type WorkspaceContext } from "@/dal/context";
import { db } from "@/db";
import {
  guardrailPolicies,
  hitlCheckpoints,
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
  confidenceBps: z.number().int().min(0).max(10_000).default(9600),
  tags: z.array(z.string().min(1).max(48)).max(16).default([]),
  startedAt: z.string().datetime().optional(),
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
  confidenceBps: number;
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

function decodeCursor(raw: string | undefined): { sortVal: string | number; id: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const res = cursorPayloadSchema.safeParse(parsed);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

export async function getTenantPolicy(
  target: { kind: "org"; orgId: string } | { kind: "sandbox"; sandboxId: string }
): Promise<GuardrailPolicyConfig> {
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

export async function maybeTriggerSimulatedFailure(
  ctx: WorkspaceContext
): Promise<void> {
  const policy = await getTenantPolicy(ctx);
  if (policy.simFailureMode) {
    await new Promise((resolve) => setTimeout(resolve, 220));
    throw new SimulatedFailureError();
  }
}

export async function incrementSandboxWriteCount(sandboxId: string, delta = 1): Promise<void> {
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

export async function ingestTraceBatch(params: {
  target: { kind: "org"; orgId: string } | { kind: "sandbox"; sandboxId: string };
  rawPayload: unknown;
  idempotencyKey?: string | null;
}): Promise<{
  insertedCount: number;
  traceIds: string[];
  externalTraceIds: string[];
  redactionsApplied: number;
  loopsBlocked: number;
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
        confidenceBps: item.confidenceBps,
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

  const result = await db.transaction(async (tx) => {
    if (params.target.kind === "org") {
      const meterUpdated = await tx
        .update(orgBillingMeters)
        .set({
          tracesUsedPeriod: sql`${orgBillingMeters.tracesUsedPeriod} + ${processed.length}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(orgBillingMeters.orgId, params.target.orgId),
            sql`${orgBillingMeters.tracesUsedPeriod} + ${processed.length} <= ${orgBillingMeters.monthlyTraceLimit}`
          )
        )
        .returning({ orgId: orgBillingMeters.orgId });

      if (meterUpdated.length === 0) {
        throw new QuotaExceededError();
      }
    } else {
      const sbUpdated = await tx
        .update(sandboxTenants)
        .set({
          writeCount: sql`${sandboxTenants.writeCount} + ${processed.length}`,
        })
        .where(
          and(
            eq(sandboxTenants.id, params.target.sandboxId),
            sql`${sandboxTenants.writeCount} + ${processed.length} <= 250`
          )
        )
        .returning({ id: sandboxTenants.id });

      if (sbUpdated.length === 0) {
        throw new SandboxWriteCapError();
      }
    }

    const traceIds: string[] = [];
    const externalTraceIds: string[] = [];

    for (const item of processed) {
      const inserted = await tx
        .insert(traces)
        .values({
          orgId: params.target.kind === "org" ? params.target.orgId : null,
          sandboxId: params.target.kind === "sandbox" ? params.target.sandboxId : null,
          isFixtureBase: false,
          externalTraceId: item.externalTraceId,
          idempotencyKey: params.idempotencyKey ?? null,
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

      const insertedTrace = inserted[0];
      if (!insertedTrace) {
        continue;
      }

      traceIds.push(insertedTrace.id);
      externalTraceIds.push(insertedTrace.externalTraceId);

      // Remap client span UUIDs cleanly so parentSpanId references always remain valid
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

      const rootSpans: (typeof spans.$inferInsert)[] = [];
      const childSpans: (typeof spans.$inferInsert)[] = [];

      for (const s of preparedSpans) {
        const spanId = (s.id ? idMap.get(s.id) : undefined) ?? crypto.randomUUID();
        const mappedParent = s.parentSpanId ? (idMap.get(s.parentSpanId) ?? null) : null;
        const row: typeof spans.$inferInsert = {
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
        if (mappedParent === null) {
          rootSpans.push(row);
        } else {
          childSpans.push(row);
        }
      }

      if (rootSpans.length > 0) {
        await tx.insert(spans).values(rootSpans);
      }
      if (childSpans.length > 0) {
        await tx.insert(spans).values(childSpans);
      }
    }

    return { traceIds, externalTraceIds };
  });

  let polarExternalCustomerId: string | null = null;
  if (params.target.kind === "org") {
    const [ownerRow] = await db
      .select({ userId: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, params.target.orgId), eq(member.role, "owner")))
      .limit(1);
    polarExternalCustomerId = ownerRow?.userId ?? null;
  }

  return {
    insertedCount: result.traceIds.length,
    traceIds: result.traceIds,
    externalTraceIds: result.externalTraceIds,
    redactionsApplied,
    loopsBlocked,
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
  confidence_bps: number;
  starred: boolean;
  reviewed: boolean;
  tags: string[];
  started_at: Date | string;
  is_fixture_base: boolean;
};

export async function queryTracesPage(
  ctx: WorkspaceContext,
  rawInput: Partial<TraceQueryInput>
): Promise<TracesPageDto> {
  assertCapability(ctx, "trace:read");
  const params = traceQuerySchema.parse(rawInput);
  const decodedCursor = decodeCursor(params.cursor);
  const fetchLimit = params.limit + 1;

  const filterClauses: ReturnType<typeof sql>[] = [];

  if (params.status !== "all") {
    filterClauses.push(sql`m.status = ${params.status}`);
  }
  if (params.service && params.service !== "all") {
    filterClauses.push(sql`m.service_name = ${params.service}`);
  }
  if (params.guardrail !== "all") {
    filterClauses.push(sql`m.guardrail_hit = ${params.guardrail}`);
  }
  if (params.env !== "all") {
    filterClauses.push(sql`m.environment = ${params.env}`);
  }
  if (params.q && params.q.trim().length > 0) {
    const pattern = `%${params.q.trim()}%`;
    filterClauses.push(
      sql`(m.external_trace_id ILIKE ${pattern} OR m.service_name ILIKE ${pattern} OR m.model ILIKE ${pattern})`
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
          ? sql`(m.started_at, m.id) < (${ts}::timestamptz, ${decodedCursor.id}::uuid)`
          : sql`(m.started_at, m.id) > (${ts}::timestamptz, ${decodedCursor.id}::uuid)`;
    } else if (params.sort === "latency_ms") {
      const val = Number(decodedCursor.sortVal);
      cursorSql =
        params.dir === "desc"
          ? sql`(m.latency_ms, m.id) < (${val}::int, ${decodedCursor.id}::uuid)`
          : sql`(m.latency_ms, m.id) > (${val}::int, ${decodedCursor.id}::uuid)`;
    } else {
      const val = Number(decodedCursor.sortVal);
      cursorSql =
        params.dir === "desc"
          ? sql`(m.cost_microcents, m.id) < (${val}::int, ${decodedCursor.id}::uuid)`
          : sql`(m.cost_microcents, m.id) > (${val}::int, ${decodedCursor.id}::uuid)`;
    }
  }

  const orderBySql =
    params.sort === "started_at"
      ? params.dir === "desc"
        ? sql`m.started_at DESC, m.id DESC`
        : sql`m.started_at ASC, m.id ASC`
      : params.sort === "latency_ms"
        ? params.dir === "desc"
          ? sql`m.latency_ms DESC, m.id DESC`
          : sql`m.latency_ms ASC, m.id ASC`
        : params.dir === "desc"
          ? sql`m.cost_microcents DESC, m.id DESC`
          : sql`m.cost_microcents ASC, m.id ASC`;

  const mergedCte =
    ctx.kind === "org"
      ? sql`
          WITH merged AS (
            SELECT
              t.id, t.external_trace_id, t.service_name, t.environment, t.prompt_version,
              t.model, t.provider, t.status, t.guardrail_hit, t.latency_ms, t.tokens_in,
              t.tokens_out, t.cost_microcents, t.confidence_bps, t.starred, t.reviewed,
              t.tags, t.started_at, t.is_fixture_base
            FROM traces t
            WHERE t.org_id = ${ctx.orgId}
          )
        `
      : sql`
          WITH merged AS (
            SELECT
              t.id, t.external_trace_id, t.service_name, t.environment, t.prompt_version,
              t.model, t.provider, t.status, t.guardrail_hit, t.latency_ms, t.tokens_in,
              t.tokens_out, t.cost_microcents, t.confidence_bps, t.starred, t.reviewed,
              t.tags, t.started_at, t.is_fixture_base
            FROM traces t
            WHERE t.sandbox_id = ${ctx.sandboxId}::uuid
            UNION ALL
            SELECT
              t.id, t.external_trace_id, t.service_name, t.environment, t.prompt_version,
              t.model, t.provider, t.status, t.guardrail_hit, t.latency_ms, t.tokens_in,
              t.tokens_out, t.cost_microcents, t.confidence_bps,
              COALESCE(o.starred, t.starred) AS starred,
              COALESCE(o.reviewed, t.reviewed) AS reviewed,
              t.tags, t.started_at, t.is_fixture_base
            FROM traces t
            LEFT JOIN sandbox_trace_overrides o
              ON o.trace_id = t.id AND o.sandbox_id = ${ctx.sandboxId}::uuid
            WHERE t.is_fixture_base = true
              AND COALESCE(o.deleted, false) = false
          )
        `;

  const [rowsResult, statsResult, pendingHitlResult] = await Promise.all([
    db.execute<RawLedgerRow>(sql`
      ${mergedCte}
      SELECT *
      FROM merged m
      WHERE ${baseFilterSql} AND ${cursorSql}
      ORDER BY ${orderBySql}
      LIMIT ${fetchLimit}
    `),
    db.execute<{
      total_count: number;
      p95_latency_ms: number | null;
      total_cost_microcents: string | number | null;
      guardrail_hits: number;
    }>(sql`
      ${mergedCte}
      SELECT
        count(*)::int AS total_count,
        COALESCE(percentile_disc(0.95) WITHIN GROUP (ORDER BY m.latency_ms), 0)::int AS p95_latency_ms,
        COALESCE(sum(m.cost_microcents), 0)::bigint AS total_cost_microcents,
        count(*) FILTER (WHERE m.guardrail_hit IS NOT NULL)::int AS guardrail_hits
      FROM merged m
      WHERE ${baseFilterSql}
    `),
    db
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
    confidenceBps: Number(r.confidence_bps),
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

  // Sandbox mode: NEVER mutate shared is_fixture_base = true rows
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