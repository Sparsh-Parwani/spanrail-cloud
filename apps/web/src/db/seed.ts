import { config as loadEnv } from "dotenv";
import { eq, sql } from "drizzle-orm";
import { createDirectDb } from "./client";
import { spans, traces } from "./schema";

loadEnv({ path: [".env.local", ".env"] });

const TOTAL_FIXTURE_TRACES = 10_000;
const RICH_WATERFALL_COUNT = 300;
const TRACE_BATCH_SIZE = 500;
const SPAN_BATCH_SIZE = 500;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deterministicUuid(rng: () => number): string {
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Math.floor(rng() * 256);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

type ServiceSpec = {
  name: string;
  weight: number;
  toolName: string;
  tags: string[];
};

const SERVICES: readonly ServiceSpec[] = [
  { name: "refund-agent", weight: 0.3, toolName: "issue_refund", tags: ["payments", "tier-1"] },
  { name: "sql-analyst", weight: 0.25, toolName: "execute_sql_query", tags: ["analytics", "warehouse"] },
  { name: "claims-router", weight: 0.25, toolName: "route_claim_payout", tags: ["claims", "compliance"] },
  { name: "doc-triage", weight: 0.2, toolName: "classify_document", tags: ["intake", "rag"] },
] as const;

type ModelSpec = {
  provider: "google" | "openai" | "anthropic";
  model: string;
  inRateMicrocentsPer1k: number;
  outRateMicrocentsPer1k: number;
  baseLatencyMs: number;
};

const MODELS: readonly ModelSpec[] = [
  { provider: "google", model: "gemini-3.8-flash", inRateMicrocentsPer1k: 750, outRateMicrocentsPer1k: 3750, baseLatencyMs: 420 },
  { provider: "google", model: "gemini-2.5-pro", inRateMicrocentsPer1k: 1250, outRateMicrocentsPer1k: 5000, baseLatencyMs: 1180 },
  { provider: "openai", model: "gpt-4.1-mini", inRateMicrocentsPer1k: 400, outRateMicrocentsPer1k: 1600, baseLatencyMs: 610 },
  { provider: "openai", model: "gpt-4.1", inRateMicrocentsPer1k: 2000, outRateMicrocentsPer1k: 8000, baseLatencyMs: 1340 },
  { provider: "anthropic", model: "claude-sonnet-4-5", inRateMicrocentsPer1k: 3000, outRateMicrocentsPer1k: 15000, baseLatencyMs: 1490 },
] as const;

function pickService(r: number): ServiceSpec {
  let acc = 0;
  for (const svc of SERVICES) {
    acc += svc.weight;
    if (r <= acc) return svc;
  }
  return SERVICES[0]!;
}

async function seedFixturePartition() {
  const { db, pool } = createDirectDb();
  const startedClock = Date.now();

  try {
    const existingRows = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(traces)
      .where(eq(traces.isFixtureBase, true));

    const existingTraceCount = existingRows[0]?.count ?? 0;

    if (existingTraceCount === TOTAL_FIXTURE_TRACES) {
      const existingSpansRows = await db.execute<{ count: number }>(sql`
        SELECT count(*)::int AS count
        FROM spans s
        INNER JOIN traces t ON t.id = s.trace_id
        WHERE t.is_fixture_base = true
      `);
      const existingSpanCount = existingSpansRows.rows[0]?.count ?? 0;
      if (existingSpanCount >= RICH_WATERFALL_COUNT * 6 + (TOTAL_FIXTURE_TRACES - RICH_WATERFALL_COUNT) * 2) {
        console.log(
          `[seed] Fixture partition already complete (${existingTraceCount.toLocaleString()} traces, ${existingSpanCount.toLocaleString()} spans). Skipping.`
        );
        return;
      }
    }

    console.log("[seed] Generating 10,000 deterministic fixture traces + 21,200 execution spans...");

    const rng = mulberry32(20261208);
    const anchorEpochMs = Date.now() - 2 * 60 * 1000;
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;

    const traceBatch: (typeof traces.$inferInsert)[] = [];
    const rootSpanBatch: (typeof spans.$inferInsert)[] = [];
    const childSpanBatch: (typeof spans.$inferInsert)[] = [];

    let insertedTraces = 0;
    let insertedRootSpans = 0;
    let insertedChildSpans = 0;

    async function flushTraces() {
      if (traceBatch.length === 0) return;
      const chunk = traceBatch.splice(0, traceBatch.length);
      await db.insert(traces).values(chunk).onConflictDoNothing({ target: traces.id });
      insertedTraces += chunk.length;
    }

    async function flushSpans(batch: (typeof spans.$inferInsert)[], isChild: boolean) {
      if (batch.length === 0) return;
      const chunk = batch.splice(0, batch.length);
      await db.insert(spans).values(chunk).onConflictDoNothing({ target: spans.id });
      if (isChild) {
        insertedChildSpans += chunk.length;
      } else {
        insertedRootSpans += chunk.length;
      }
    }

    for (let i = 0; i < TOTAL_FIXTURE_TRACES; i += 1) {
      const traceId = deterministicUuid(rng);
      const service = pickService(rng());
      const envRoll = rng();
      const environment: "production" | "staging" | "sandbox" =
        envRoll < 0.78 ? "production" : envRoll < 0.94 ? "staging" : "sandbox";
      const promptVersion = rng() < 0.64 ? "v15" : "v14";

      const statusRoll = rng();
      let status: "ok" | "error" | "pending_approval" | "blocked" | "cached";
      let guardrailHit:
        | "pii_redacted"
        | "loop_broken"
        | "spend_gate"
        | "semantic_cache"
        | "hitl_pause"
        | null = null;

      if (statusRoll < 0.78) {
        status = "ok";
        if (rng() < 0.14) {
          guardrailHit = "pii_redacted";
        }
      } else if (statusRoll < 0.89) {
        status = "cached";
        guardrailHit = "semantic_cache";
      } else if (statusRoll < 0.945) {
        status = "error";
      } else if (statusRoll < 0.98) {
        status = "blocked";
        guardrailHit = rng() < 0.55 ? "loop_broken" : "spend_gate";
      } else {
        status = "pending_approval";
        guardrailHit = "hitl_pause";
      }

      const modelSpec = MODELS[Math.floor(rng() * MODELS.length)]!;
      const provider: "google" | "openai" | "anthropic" | "deterministic" =
        status === "cached" ? "deterministic" : modelSpec.provider;
      const model = status === "cached" ? "spanrail-cache-v1" : modelSpec.model;

      const tokensIn = status === "cached" ? 0 : Math.floor(380 + rng() * 3400);
      const tokensOut = status === "cached" ? 0 : Math.floor(90 + rng() * 980);
      const costMicrocents =
        status === "cached"
          ? 0
          : Math.max(
              15,
              Math.round(
                (tokensIn * modelSpec.inRateMicrocentsPer1k +
                  tokensOut * modelSpec.outRateMicrocentsPer1k) /
                  1000
              )
            );

      const jitter = 0.55 + rng() * 1.35;
      const tailSpike = rng() < 0.04 ? Math.floor(1400 + rng() * 2800) : 0;
      const latencyMs =
        status === "cached"
          ? Math.floor(14 + rng() * 36)
          : Math.max(120, Math.round(modelSpec.baseLatencyMs * jitter + tailSpike));

      const confidenceBps =
        status === "pending_approval"
          ? Math.floor(5400 + rng() * 2500)
          : status === "error" || status === "blocked"
            ? Math.floor(4200 + rng() * 3600)
            : Math.floor(8300 + rng() * 1650);

      const progress = i / TOTAL_FIXTURE_TRACES;
      const offsetMs = Math.floor(progress * thirtyDaysMs + rng() * 45_000);
      const startedAt = new Date(anchorEpochMs - offsetMs);

      const extId = `tr_fx_${String(TOTAL_FIXTURE_TRACES - i).padStart(6, "0")}`;

      traceBatch.push({
        id: traceId,
        orgId: null,
        sandboxId: null,
        isFixtureBase: true,
        externalTraceId: extId,
        idempotencyKey: null,
        serviceName: service.name,
        environment,
        promptVersion,
        model,
        provider,
        status,
        guardrailHit,
        latencyMs,
        tokensIn,
        tokensOut,
        costMicrocents,
        confidenceBps,
        starred: i < 12 && i % 4 === 0,
        reviewed: i < 20 && i % 3 === 0,
        tags: guardrailHit ? [...service.tags, guardrailHit] : service.tags,
        startedAt,
        createdAt: startedAt,
      });

      if (i < RICH_WATERFALL_COUNT) {
        const rootId = deterministicUuid(rng);
        const retrievalId = deterministicUuid(rng);
        const guardrailId = deterministicUuid(rng);
        const planLlmId = deterministicUuid(rng);
        const toolId = deterministicUuid(rng);
        const synthLlmId = deterministicUuid(rng);

        const retrievalDur = Math.max(12, Math.round(latencyMs * 0.12));
        const guardDur = Math.max(6, Math.round(latencyMs * 0.06));
        const planDur = Math.max(25, Math.round(latencyMs * 0.34));
        const toolDur = Math.max(18, Math.round(latencyMs * 0.24));
        const synthStart = retrievalDur + guardDur + planDur + toolDur;
        const synthDur = Math.max(10, latencyMs - synthStart);

        const halfIn = Math.floor(tokensIn * 0.55);
        const halfOut = Math.floor(tokensOut * 0.45);
        const halfCost = Math.floor(costMicrocents * 0.52);

        rootSpanBatch.push({
          id: rootId,
          traceId,
          parentSpanId: null,
          name: `${service.name}.execute`,
          kind: "llm",
          status,
          startOffsetMs: 0,
          durationMs: latencyMs,
          tokensIn,
          tokensOut,
          costMicrocents,
          attributesJson: {
            service: service.name,
            prompt_version: promptVersion,
            model,
            provider,
            confidence_bps: confidenceBps,
          },
          createdAt: startedAt,
        });

        childSpanBatch.push(
          {
            id: retrievalId,
            traceId,
            parentSpanId: rootId,
            name: "context.vector_retrieve",
            kind: "retrieval",
            status: "ok",
            startOffsetMs: 4,
            durationMs: retrievalDur,
            tokensIn: 0,
            tokensOut: 0,
            costMicrocents: 0,
            attributesJson: {
              index: `${service.name}-kb-v3`,
              top_k: 5,
              max_similarity: Number((0.81 + rng() * 0.16).toFixed(3)),
            },
            createdAt: startedAt,
          },
          {
            id: guardrailId,
            traceId,
            parentSpanId: rootId,
            name: guardrailHit === "semantic_cache" ? "guardrail.semantic_cache" : "guardrail.pii_policy_scan",
            kind: "guardrail",
            status: status === "blocked" ? "blocked" : status === "cached" ? "cached" : "ok",
            startOffsetMs: 4 + retrievalDur,
            durationMs: guardDur,
            tokensIn: 0,
            tokensOut: 0,
            costMicrocents: 0,
            attributesJson:
              guardrailHit === "pii_redacted"
                ? {
                    policy: "pii_redaction_v2",
                    sanitized_preview: "Customer email [REDACTED_PII:EMAIL] card [REDACTED_PII:CARD]",
                    _pii_receipt: {
                      total_redactions: 2,
                      redacted_fields: ["prompt_excerpt"],
                      detectors: { email: 1, card: 1 },
                    },
                  }
                : guardrailHit === "semantic_cache"
                  ? {
                      policy: "semantic_cache",
                      cache_hit: true,
                      cosine_similarity: 0.986,
                      saved_microcents: 4200,
                    }
                  : {
                      policy: guardrailHit ?? "inline_policy_pass",
                      redactions: 0,
                      loop_depth: guardrailHit === "loop_broken" ? 5 : 1,
                    },
            createdAt: startedAt,
          },
          {
            id: planLlmId,
            traceId,
            parentSpanId: rootId,
            name: `llm.plan (${model})`,
            kind: "llm",
            status: status === "cached" ? "cached" : "ok",
            startOffsetMs: 4 + retrievalDur + guardDur,
            durationMs: planDur,
            tokensIn: halfIn,
            tokensOut: halfOut,
            costMicrocents: halfCost,
            attributesJson: {
              model,
              provider,
              temperature: 0.1,
              selected_tool: service.toolName,
            },
            createdAt: startedAt,
          },
          {
            id: toolId,
            traceId,
            parentSpanId: rootId,
            name: status === "pending_approval" ? `hitl.gate:${service.toolName}` : `tool.${service.toolName}`,
            kind: status === "pending_approval" ? "hitl" : "tool",
            status,
            startOffsetMs: 4 + retrievalDur + guardDur + planDur,
            durationMs: toolDur,
            tokensIn: 0,
            tokensOut: 0,
            costMicrocents: 0,
            attributesJson: {
              tool: service.toolName,
              irreversible: service.name !== "doc-triage",
              policy_verdict: status === "pending_approval" ? "paused_for_human_review" : status,
            },
            createdAt: startedAt,
          },
          {
            id: synthLlmId,
            traceId,
            parentSpanId: rootId,
            name: `llm.synthesize (${model})`,
            kind: "llm",
            status,
            startOffsetMs: Math.min(synthStart, Math.max(0, latencyMs - 10)),
            durationMs: synthDur,
            tokensIn: Math.max(0, tokensIn - halfIn),
            tokensOut: Math.max(0, tokensOut - halfOut),
            costMicrocents: Math.max(0, costMicrocents - halfCost),
            attributesJson: {
              model,
              finish_reason: status === "ok" ? "stop" : status,
            },
            createdAt: startedAt,
          }
        );
      } else {
        const rootId = deterministicUuid(rng);
        const childId = deterministicUuid(rng);
        const childOffset = Math.max(8, Math.round(latencyMs * 0.42));
        const childDur = Math.max(6, latencyMs - childOffset);

        rootSpanBatch.push({
          id: rootId,
          traceId,
          parentSpanId: null,
          name: `llm.${model}`,
          kind: status === "cached" ? "guardrail" : "llm",
          status,
          startOffsetMs: 0,
          durationMs: latencyMs,
          tokensIn,
          tokensOut,
          costMicrocents,
          attributesJson: {
            service: service.name,
            model,
            prompt_version: promptVersion,
          },
          createdAt: startedAt,
        });

        childSpanBatch.push({
          id: childId,
          traceId,
          parentSpanId: rootId,
          name: guardrailHit ? `guardrail.${guardrailHit}` : `tool.${service.toolName}`,
          kind: guardrailHit ? "guardrail" : "tool",
          status,
          startOffsetMs: childOffset,
          durationMs: childDur,
          tokensIn: 0,
          tokensOut: 0,
          costMicrocents: 0,
          attributesJson: {
            tool: service.toolName,
            guardrail_hit: guardrailHit,
          },
          createdAt: startedAt,
        });
      }

      if (traceBatch.length >= TRACE_BATCH_SIZE) {
        await flushTraces();
        await flushSpans(rootSpanBatch, false);
        await flushSpans(childSpanBatch, true);
      }
      if (childSpanBatch.length >= SPAN_BATCH_SIZE) {
        await flushTraces();
        await flushSpans(rootSpanBatch, false);
        await flushSpans(childSpanBatch, true);
      }
    }

    await flushTraces();
    await flushSpans(rootSpanBatch, false);
    await flushSpans(childSpanBatch, true);

    await db.execute(sql`ANALYZE traces`);
    await db.execute(sql`ANALYZE spans`);

    const elapsedSec = ((Date.now() - startedClock) / 1000).toFixed(2);
    console.log(
      `[seed] Complete in ${elapsedSec}s — processed ${insertedTraces.toLocaleString()} traces, ${(insertedRootSpans + insertedChildSpans).toLocaleString()} spans.`
    );
  } finally {
    await pool.end();
  }
}

seedFixturePartition().catch((err) => {
  console.error("[seed] Failed:", err);
  process.exitCode = 1;
});