import "server-only";
import crypto from "node:crypto";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createAISDKObserver, createSpanrail } from "@spanrail/sdk";
import { generateText, isStepCount, tool } from "ai";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { assertCapability, type WorkspaceContext } from "@/dal/context";
import { consumeRateLimitBucket } from "@/dal/sandbox";
import { getTenantPolicy, ingestTraceBatch } from "@/dal/traces";
import { db } from "@/db";
import { hitlCheckpoints, sandboxTenants, spans } from "@/db/schema";
import { estimateCostMicrocents } from "@/lib/guardrails";

export const runAgentRequestSchema = z.object({
  scenario: z
    .enum(["refund_1420", "sql_write_prod", "wire_payout_escalation"])
    .default("refund_1420"),
  mode: z.enum(["auto", "byok", "deterministic"]).default("auto"),
  byok: z
    .object({
      provider: z.enum(["openai", "anthropic", "google"]),
      apiKey: z.string().min(10).max(256),
      model: z.string().min(2).max(96).optional(),
    })
    .optional(),
});

export type RunAgentRequest = z.infer<typeof runAgentRequestSchema>;

interface ScenarioBlueprint {
  agentName: string;
  toolName: string;
  userPrompt: string;
  estimatedImpactCents: number;
  confidenceBps: number;
  irreversible: boolean;
  defaultProposedPayload: Record<string, unknown>;
  riskSummary: (thresholdCents: number, minConfBps: number) => string;
}

const SCENARIOS: Record<RunAgentRequest["scenario"], ScenarioBlueprint> = {
  refund_1420: {
    agentName: "refund-agent",
    toolName: "issue_refund",
    userPrompt:
      "Customer maya@northstar-retail.test paid twice on enterprise invoice ORD-88412 using card 4242-4242-4242-4242. Propose an issue_refund call for $1,420.00 (142000 cents).",
    estimatedImpactCents: 142_000,
    confidenceBps: 6840,
    irreversible: true,
    defaultProposedPayload: {
      order_id: "ORD-88412",
      customer_ref: "cus_northstar_491",
      amount_cents: 142_000,
      currency: "USD",
      reason: "duplicate_enterprise_invoice",
      notify_customer: true,
    },
    riskSummary: (thresholdCents, minConfBps) =>
      `Proposed refund ($1,420.00) exceeds policy threshold ($${(thresholdCents / 100).toFixed(2)}) and confidence (68.4%) is below ${(minConfBps / 100).toFixed(1)}%.`,
  },
  sql_write_prod: {
    agentName: "sql-analyst",
    toolName: "execute_sql_write",
    userPrompt:
      "Finance requested marking 1,842 open invoices in cohort q4-migration as credit_pending in billing_prod. Propose execute_sql_write.",
    estimatedImpactCents: 84_500,
    confidenceBps: 7410,
    irreversible: true,
    defaultProposedPayload: {
      database: "billing_prod",
      statement:
        "UPDATE invoices SET status = 'credit_pending' WHERE cohort = 'q4-migration' AND status = 'open'",
      estimated_rows: 1842,
      dry_run_passed: true,
    },
    riskSummary: (_thresholdCents, minConfBps) =>
      `Irreversible SQL UPDATE affects 1,842 production billing rows with confidence 74.1% (< ${(minConfBps / 100).toFixed(1)}%).`,
  },
  wire_payout_escalation: {
    agentName: "claims-router",
    toolName: "wire_payout",
    userPrompt:
      "Escalated enterprise outage claim CLM-9920 requests a $2,850.00 wire payout (285000 cents) to vendor account acct_8821.",
    estimatedImpactCents: 285_000,
    confidenceBps: 7120,
    irreversible: true,
    defaultProposedPayload: {
      claim_id: "CLM-9920",
      amount_cents: 285_000,
      currency: "USD",
      destination_masked: "acct_****8821",
      priority: "same_day_wire",
    },
    riskSummary: (thresholdCents, minConfBps) =>
      `Same-day wire payout ($2,850.00) exceeds policy threshold ($${(thresholdCents / 100).toFixed(2)}) with confidence 71.2% (< ${(minConfBps / 100).toFixed(1)}%).`,
  },
};

function todayUtcKey(): string {
  return new Date().toISOString().slice(0, 10);
}

async function acquireLiveLlmSlot(ctx: WorkspaceContext): Promise<{
  allowed: boolean;
  reason?: string;
}> {
  const globalCap = await consumeRateLimitBucket({
    key: `global_gemini_daily:${todayUtcKey()}`,
    limit: 200,
    windowMs: 24 * 60 * 60 * 1000,
  });
  if (!globalCap.allowed) {
    return { allowed: false, reason: "daily_server_llm_budget_reached" };
  }

  if (ctx.kind === "sandbox") {
    const updated = await db
      .update(sandboxTenants)
      .set({
        liveLlmCalls: sql`${sandboxTenants.liveLlmCalls} + 1`,
      })
      .where(and(eq(sandboxTenants.id, ctx.sandboxId), sql`${sandboxTenants.liveLlmCalls} < 5`))
      .returning({ id: sandboxTenants.id });

    if (updated.length === 0) {
      return { allowed: false, reason: "sandbox_live_llm_cap_reached" };
    }
  } else {
    const orgCap = await consumeRateLimitBucket({
      key: `org_gemini_daily:${ctx.orgId}:${todayUtcKey()}`,
      limit: 5,
      windowMs: 24 * 60 * 60 * 1000,
    });
    if (!orgCap.allowed) {
      return { allowed: false, reason: "org_daily_server_llm_cap_reached" };
    }
  }

  return { allowed: true };
}

export async function runHitlDemoAgent(
  ctx: WorkspaceContext,
  input: RunAgentRequest
): Promise<{
  traceId: string;
  externalTraceId: string;
  checkpointId: string | null;
  pausedForApproval: boolean;
  modeUsed: "live_gemini" | "byok_openai" | "byok_anthropic" | "byok_google" | "deterministic";
  fallbackReason?: string;
}> {
  assertCapability(ctx, "hitl:trigger");

  const scenario = SCENARIOS[input.scenario];
  const policy = await getTenantPolicy(ctx);
  const requiresHitl =
    scenario.estimatedImpactCents > policy.hitlSpendThresholdCents ||
    scenario.confidenceBps < policy.hitlMinConfidenceBps;

  let modeUsed: "live_gemini" | "byok_openai" | "byok_anthropic" | "byok_google" | "deterministic" =
    "deterministic";
  let fallbackReason: string | undefined;
  let modelId = process.env.GEMINI_MODEL_ID?.trim() || "gemini-3.8-flash";
  let providerName: "google" | "openai" | "anthropic" | "deterministic" = "deterministic";
  let proposedPayload: Record<string, unknown> = { ...scenario.defaultProposedPayload };

  // Capture @spanrail/sdk flush payloads in-process and route into the exact production ingestTraceBatch()
  let capturedIngestResult: Awaited<ReturnType<typeof ingestTraceBatch>> | null = null;

  const inProcessFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const rawBody = JSON.parse(String(init?.body ?? "{}"));
    const idempotencyKey =
      (init?.headers as Record<string, string> | undefined)?.["Idempotency-Key"] ?? null;
    capturedIngestResult = await ingestTraceBatch({
      target:
        ctx.kind === "org"
          ? { kind: "org", orgId: ctx.orgId }
          : { kind: "sandbox", sandboxId: ctx.sandboxId },
      rawPayload: rawBody,
      idempotencyKey,
    });
    return new Response(JSON.stringify({ ok: true }), { status: 201 });
  }) as unknown as typeof globalThis.fetch;

  const sdkClient = createSpanrail({
    apiKey: "sr_internal_dogfood",
    service: scenario.agentName,
    environment: ctx.kind === "sandbox" ? "sandbox" : "production",
    batchSize: 10,
    flushIntervalMs: 0,
    maxRetries: 0,
    fetch: inProcessFetch,
  });

  // Decide execution engine: BYOK -> Server Gemini -> Deterministic Replay
  let liveModel: ReturnType<ReturnType<typeof createGoogle>> | ReturnType<ReturnType<typeof createOpenAI>> | ReturnType<ReturnType<typeof createAnthropic>> | null = null;

  if (input.mode === "byok" && input.byok) {
    // Ephemeral in-memory only — NEVER logged or persisted
    if (input.byok.provider === "openai") {
      modelId = input.byok.model?.trim() || "gpt-4.1-mini";
      liveModel = createOpenAI({ apiKey: input.byok.apiKey })(modelId);
      modeUsed = "byok_openai";
      providerName = "openai";
    } else if (input.byok.provider === "anthropic") {
      modelId = input.byok.model?.trim() || "claude-sonnet-4-5";
      liveModel = createAnthropic({ apiKey: input.byok.apiKey })(modelId);
      modeUsed = "byok_anthropic";
      providerName = "anthropic";
    } else {
      modelId = input.byok.model?.trim() || "gemini-3.8-flash";
      liveModel = createGoogle({ apiKey: input.byok.apiKey })(modelId);
      modeUsed = "byok_google";
      providerName = "google";
    }
  } else if (input.mode === "auto") {
    const serverGeminiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim();
    if (!serverGeminiKey) {
      fallbackReason = "server_gemini_key_unset";
    } else {
      const slot = await acquireLiveLlmSlot(ctx);
      if (slot.allowed) {
        liveModel = createGoogle({ apiKey: serverGeminiKey })(modelId);
        modeUsed = "live_gemini";
        providerName = "google";
      } else {
        fallbackReason = slot.reason;
      }
    }
  }

  const traceHandle = sdkClient.startTrace({
    name: `${scenario.agentName}.execute`,
    promptVersion: "v15",
    model: liveModel ? modelId : "spanrail-deterministic-v1",
    provider: liveModel ? providerName : "deterministic",
    confidenceBps: scenario.confidenceBps,
    tags: [input.scenario, requiresHitl ? "hitl_pause" : "auto_approved"],
  });

  // Always record pre-execution retrieval + inline PII guardrail spans
  traceHandle.span({
    name: "context.policy_retrieve",
    kind: "retrieval",
    status: "ok",
    startOffsetMs: 6,
    durationMs: 38,
    attributes: {
      scenario: input.scenario,
      policy_spend_threshold_cents: policy.hitlSpendThresholdCents,
      policy_min_confidence_bps: policy.hitlMinConfidenceBps,
    },
  });

  traceHandle.span({
    name: "guardrail.pii_policy_scan",
    kind: "guardrail",
    status: "ok",
    startOffsetMs: 44,
    durationMs: 19,
    attributes: {
      policy: "inline_pii_v2",
      prompt_excerpt: scenario.userPrompt,
    },
  });

  if (liveModel) {
    try {
      const observer = createAISDKObserver(traceHandle, {
        model: modelId,
        costEstimator: (tIn, tOut) => estimateCostMicrocents(modelId, tIn, tOut),
      });

      await generateText({
        model: liveModel,
        instructions:
          "You are a production operations agent governed by Spanrail Cloud. Call propose_sensitive_action with the exact structured parameters requested by the user. Never include raw emails or payment card numbers in your rationale.",
        prompt: scenario.userPrompt,
        maxOutputTokens: 700,
        abortSignal: AbortSignal.timeout(15_000),
        stopWhen: isStepCount(2),
        onStepEnd: observer,
        tools: {
          propose_sensitive_action: tool({
            description: `Propose an execution payload for ${scenario.toolName}`,
            inputSchema: z.object({
              summary: z.string().max(240),
              amount_cents: z.number().int().min(0).optional(),
              target_ref: z.string().max(120).optional(),
            }),
            execute: async (args) => {
              proposedPayload = {
                ...scenario.defaultProposedPayload,
                ...(typeof args.amount_cents === "number" && args.amount_cents > 0
                  ? { amount_cents: args.amount_cents }
                  : {}),
                ...(args.target_ref ? { target_ref: args.target_ref } : {}),
                agent_summary: args.summary,
              };
              return {
                intercepted: requiresHitl,
                verdict: requiresHitl ? "PENDING_APPROVAL" : "AUTO_EXECUTED",
              };
            },
          }),
        },
      });
    } catch (error) {
      // Clean non-blocking fallback to deterministic replay if live LLM fails or times out
      modeUsed = "deterministic";
      providerName = "deterministic";
      fallbackReason = error instanceof Error ? `live_llm_fallback: ${error.message.slice(0, 80)}` : "live_llm_fallback";
      traceHandle.span({
        name: "llm.deterministic_plan",
        kind: "llm",
        status: "ok",
        startOffsetMs: 70,
        durationMs: 215,
        tokensIn: 1180,
        tokensOut: 264,
        costMicrocents: 402,
        attributes: {
          fallback_reason: fallbackReason,
          selected_tool: scenario.toolName,
        },
      });
    }
  } else {
    traceHandle.span({
      name: "llm.deterministic_plan",
      kind: "llm",
      status: "ok",
      startOffsetMs: 70,
      durationMs: 245,
      tokensIn: 1240,
      tokensOut: 290,
      costMicrocents: 432,
      attributes: {
        mode: "deterministic_replay",
        fallback_reason: fallbackReason ?? null,
        selected_tool: scenario.toolName,
      },
    });
  }

  traceHandle.span({
    name: requiresHitl ? `hitl.gate:${scenario.toolName}` : `tool.${scenario.toolName}`,
    kind: requiresHitl ? "hitl" : "tool",
    status: requiresHitl ? "pending_approval" : "ok",
    startOffsetMs: 330,
    durationMs: 85,
    attributes: {
      tool: scenario.toolName,
      irreversible: scenario.irreversible,
      estimated_impact_cents: scenario.estimatedImpactCents,
      policy_verdict: requiresHitl ? "paused_for_human_review" : "auto_approved_under_policy",
      proposed_payload: proposedPayload,
    },
  });

  const finalized = traceHandle.end({
    status: requiresHitl ? "pending_approval" : "ok",
    guardrailHit: requiresHitl ? "hitl_pause" : null,
    confidenceBps: scenario.confidenceBps,
    latencyMs: 440 + Math.floor(crypto.randomInt(40, 260)),
  });

  await sdkClient.shutdown();

  const ingestRes = capturedIngestResult as Awaited<ReturnType<typeof ingestTraceBatch>> | null;
  const traceId = ingestRes?.traceIds[0];
  if (!traceId) {
    throw new Error("Failed to persist instrumented agent trace via @spanrail/sdk.");
  }

  let checkpointId: string | null = null;
  if (requiresHitl) {
    const [gateSpan] = await db
      .select({ id: spans.id })
      .from(spans)
      .where(and(eq(spans.traceId, traceId), eq(spans.kind, "hitl")))
      .limit(1);

    const [createdCheckpoint] = await db
      .insert(hitlCheckpoints)
      .values({
        orgId: ctx.kind === "org" ? ctx.orgId : null,
        sandboxId: ctx.kind === "sandbox" ? ctx.sandboxId : null,
        traceId,
        spanId: gateSpan?.id ?? null,
        agentName: scenario.agentName,
        toolName: scenario.toolName,
        riskReason: scenario.riskSummary(
          policy.hitlSpendThresholdCents,
          policy.hitlMinConfidenceBps
        ),
        irreversible: scenario.irreversible,
        confidenceBps: scenario.confidenceBps,
        estimatedImpactCents: scenario.estimatedImpactCents,
        proposedPayload,
        state: "PENDING_APPROVAL",
        version: 1,
      })
      .returning({ id: hitlCheckpoints.id });

    checkpointId = createdCheckpoint?.id ?? null;
  }

  return {
    traceId,
    externalTraceId: finalized.externalTraceId,
    checkpointId,
    pausedForApproval: requiresHitl,
    modeUsed,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}