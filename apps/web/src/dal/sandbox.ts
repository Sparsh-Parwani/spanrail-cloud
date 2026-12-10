import "server-only";
import crypto from "node:crypto";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  evalRuns,
  guardrailPolicies,
  hitlCheckpoints,
  ingestIdempotencyKeys,
  rateLimitBuckets,
  sandboxTenants,
  semanticCacheEntries,
  spans,
  traces,
} from "@/db/schema";
import { getSandboxCookieSecret } from "@/lib/env";

export const SANDBOX_COOKIE_NAME = "sr_sandbox";
export const SANDBOX_TTL_SECONDS = 24 * 60 * 60;

function hmacSignToken(rawTokenHex: string): string {
  return crypto
    .createHmac("sha256", getSandboxCookieSecret())
    .update(rawTokenHex)
    .digest("hex");
}

export function hashSandboxToken(rawTokenHex: string): string {
  return crypto.createHash("sha256").update(rawTokenHex).digest("hex");
}

export function createSignedSandboxCookie(): { cookieValue: string; tokenHash: string } {
  const rawTokenHex = crypto.randomBytes(32).toString("hex");
  const signature = hmacSignToken(rawTokenHex);
  return {
    cookieValue: `${rawTokenHex}.${signature}`,
    tokenHash: hashSandboxToken(rawTokenHex),
  };
}

export function verifySandboxCookieValue(cookieValue: string | undefined | null): string | null {
  if (!cookieValue || typeof cookieValue !== "string") return null;
  const dotIdx = cookieValue.indexOf(".");
  if (dotIdx <= 0 || dotIdx === cookieValue.length - 1) return null;

  const rawTokenHex = cookieValue.slice(0, dotIdx);
  const suppliedSig = cookieValue.slice(dotIdx + 1);
  if (!/^[a-f0-9]{64}$/i.test(rawTokenHex) || !/^[a-f0-9]{64}$/i.test(suppliedSig)) {
    return null;
  }

  const expectedSig = hmacSignToken(rawTokenHex);
  const suppliedBuf = Buffer.from(suppliedSig, "hex");
  const expectedBuf = Buffer.from(expectedSig, "hex");
  if (suppliedBuf.length !== expectedBuf.length) {
    return null;
  }
  if (!crypto.timingSafeEqual(suppliedBuf, expectedBuf)) {
    return null;
  }
  return hashSandboxToken(rawTokenHex);
}

export async function consumeRateLimitBucket(params: {
  key: string;
  limit: number;
  windowMs: number;
  cost?: number;
}): Promise<{ allowed: boolean; count: number; remaining: number; resetAt: Date }> {
  const cost = Math.max(1, Math.round(params.cost ?? 1));
  const now = new Date();
  const nextReset = new Date(now.getTime() + params.windowMs);

  const [row] = await db
    .insert(rateLimitBuckets)
    .values({
      key: params.key,
      count: cost,
      resetAt: nextReset,
    })
    .onConflictDoUpdate({
      target: rateLimitBuckets.key,
      set: {
        count: sql`CASE WHEN ${rateLimitBuckets.resetAt} <= now() THEN ${cost} ELSE ${rateLimitBuckets.count} + ${cost} END`,
        resetAt: sql`CASE WHEN ${rateLimitBuckets.resetAt} <= now() THEN ${nextReset.toISOString()}::timestamptz ELSE ${rateLimitBuckets.resetAt} END`,
      },
    })
    .returning({
      count: rateLimitBuckets.count,
      resetAt: rateLimitBuckets.resetAt,
    });

  const count = row?.count ?? cost;
  const resetAt = row?.resetAt ?? nextReset;
  return {
    allowed: count <= params.limit,
    count,
    remaining: Math.max(0, params.limit - count),
    resetAt,
  };
}

export async function findActiveSandboxByCookie(cookieValue: string | undefined | null) {
  const tokenHash = verifySandboxCookieValue(cookieValue);
  if (!tokenHash) return null;

  const [tenant] = await db
    .select({
      id: sandboxTenants.id,
      writeCount: sandboxTenants.writeCount,
      liveLlmCalls: sandboxTenants.liveLlmCalls,
      simFailureMode: sandboxTenants.simFailureMode,
      expiresAt: sandboxTenants.expiresAt,
      createdAt: sandboxTenants.createdAt,
    })
    .from(sandboxTenants)
    .where(and(eq(sandboxTenants.tokenHash, tokenHash), gt(sandboxTenants.expiresAt, new Date())))
    .limit(1);

  return tenant ?? null;
}

export class SandboxRateLimitError extends Error {
  readonly status = 429;
  readonly resetAt: Date;

  constructor(resetAt: Date) {
    super("Sandbox provisioning rate limit exceeded. Try again later or sign in.");
    this.name = "SandboxRateLimitError";
    this.resetAt = resetAt;
  }
}

export async function bootstrapSandboxForIp(
  ipAddress: string,
  isTrustedLocalLoopback = false
): Promise<{
  sandboxId: string;
  cookieValue: string;
  expiresAt: Date;
}> {
  const normalizedIp = ipAddress.trim() || "127.0.0.1";
  const hourlyLimit = isTrustedLocalLoopback && !process.env.VERCEL ? 120 : 10;

  const bucket = await consumeRateLimitBucket({
    key: `sandbox_boot:${normalizedIp}`,
    limit: hourlyLimit,
    windowMs: 60 * 60 * 1000,
  });

  if (!bucket.allowed) {
    throw new SandboxRateLimitError(bucket.resetAt);
  }

  const { cookieValue, tokenHash } = createSignedSandboxCookie();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SANDBOX_TTL_SECONDS * 1000);

  const refundTraceStarted = new Date(now.getTime() - 95_000);
  const sqlTraceStarted = new Date(now.getTime() - 42_000);
  const resolvedTraceStarted = new Date(now.getTime() - 8 * 60 * 1000);

  const sandboxId = await db.transaction(async (tx) => {
    const [tenant] = await tx
      .insert(sandboxTenants)
      .values({
        tokenHash,
        writeCount: 0,
        liveLlmCalls: 0,
        simFailureMode: false,
        expiresAt,
      })
      .returning({ id: sandboxTenants.id });

    const sbId = tenant!.id;

    await tx.insert(guardrailPolicies).values({
      orgId: null,
      sandboxId: sbId,
      semanticCacheEnabled: true,
      piiRedactionEnabled: true,
      loopBreakerEnabled: true,
      hitlSpendThresholdCents: 50_000,
      hitlMinConfidenceBps: 8200,
      simFailureMode: false,
    });

    const [refundTrace, sqlTrace, completedTrace] = await tx
      .insert(traces)
      .values([
        {
          orgId: null,
          sandboxId: sbId,
          isFixtureBase: false,
          externalTraceId: `tr_sb_refund_${sbId.slice(0, 8)}`,
          serviceName: "refund-agent",
          environment: "sandbox",
          promptVersion: "v15",
          model: "gemini-3.8-flash",
          provider: "google",
          status: "pending_approval",
          guardrailHit: "hitl_pause",
          latencyMs: 912,
          tokensIn: 1420,
          tokensOut: 318,
          costMicrocents: 2258,
          confidenceBps: 6840,
          starred: true,
          reviewed: false,
          tags: ["payments", "hitl_pause", "starter"],
          startedAt: refundTraceStarted,
        },
        {
          orgId: null,
          sandboxId: sbId,
          isFixtureBase: false,
          externalTraceId: `tr_sb_sql_${sbId.slice(0, 8)}`,
          serviceName: "sql-analyst",
          environment: "sandbox",
          promptVersion: "v15",
          model: "gpt-4.1-mini",
          provider: "openai",
          status: "pending_approval",
          guardrailHit: "hitl_pause",
          latencyMs: 1184,
          tokensIn: 1860,
          tokensOut: 410,
          costMicrocents: 1400,
          confidenceBps: 7410,
          starred: false,
          reviewed: false,
          tags: ["warehouse", "ddl-write", "hitl_pause"],
          startedAt: sqlTraceStarted,
        },
        {
          orgId: null,
          sandboxId: sbId,
          isFixtureBase: false,
          externalTraceId: `tr_sb_resolved_${sbId.slice(0, 8)}`,
          serviceName: "claims-router",
          environment: "sandbox",
          promptVersion: "v15",
          model: "claude-sonnet-4-5",
          provider: "anthropic",
          status: "ok",
          guardrailHit: "pii_redacted",
          latencyMs: 1340,
          tokensIn: 1640,
          tokensOut: 492,
          costMicrocents: 12300,
          confidenceBps: 9180,
          starred: false,
          reviewed: true,
          tags: ["claims", "pii_redacted", "approved"],
          startedAt: resolvedTraceStarted,
        },
      ])
      .returning({ id: traces.id });

    const [refundRoot, sqlRoot, completedRoot] = await tx
      .insert(spans)
      .values([
        {
          traceId: refundTrace!.id,
          parentSpanId: null,
          name: "refund-agent.execute",
          kind: "llm",
          status: "pending_approval",
          startOffsetMs: 0,
          durationMs: 912,
          tokensIn: 1420,
          tokensOut: 318,
          costMicrocents: 2258,
          attributesJson: {
            service: "refund-agent",
            prompt_version: "v15",
            ticket_id: "TKT-90482",
          },
          createdAt: refundTraceStarted,
        },
        {
          traceId: sqlTrace!.id,
          parentSpanId: null,
          name: "sql-analyst.execute",
          kind: "llm",
          status: "pending_approval",
          startOffsetMs: 0,
          durationMs: 1184,
          tokensIn: 1860,
          tokensOut: 410,
          costMicrocents: 1400,
          attributesJson: {
            service: "sql-analyst",
            target_schema: "billing_prod",
          },
          createdAt: sqlTraceStarted,
        },
        {
          traceId: completedTrace!.id,
          parentSpanId: null,
          name: "claims-router.execute",
          kind: "llm",
          status: "ok",
          startOffsetMs: 0,
          durationMs: 1340,
          tokensIn: 1640,
          tokensOut: 492,
          costMicrocents: 12300,
          attributesJson: {
            service: "claims-router",
            claim_id: "CLM-7712",
          },
          createdAt: resolvedTraceStarted,
        },
      ])
      .returning({ id: spans.id });

    const insertedChildSpans = await tx
      .insert(spans)
      .values([
        {
          traceId: refundTrace!.id,
          parentSpanId: refundRoot!.id,
          name: "guardrail.pii_policy_scan",
          kind: "guardrail",
          status: "ok",
          startOffsetMs: 18,
          durationMs: 24,
          attributesJson: {
            policy: "pii_redaction_v2",
            redactions: 1,
            redacted_fields: ["prompt_excerpt"],
            detectors: { email: 1 },
            sanitized_preview: "Refund requested by [REDACTED_PII:EMAIL] on order ORD-88412",
          },
          createdAt: refundTraceStarted,
        },
        {
          traceId: refundTrace!.id,
          parentSpanId: refundRoot!.id,
          name: "hitl.gate:issue_refund",
          kind: "hitl",
          status: "pending_approval",
          startOffsetMs: 640,
          durationMs: 272,
          attributesJson: {
            tool: "issue_refund",
            amount_cents: 142_000,
            policy_threshold_cents: 50_000,
            verdict: "paused_for_human_review",
          },
          createdAt: refundTraceStarted,
        },
        {
          traceId: sqlTrace!.id,
          parentSpanId: sqlRoot!.id,
          name: "hitl.gate:execute_sql_write",
          kind: "hitl",
          status: "pending_approval",
          startOffsetMs: 810,
          durationMs: 374,
          attributesJson: {
            tool: "execute_sql_write",
            estimated_rows: 1842,
            verdict: "paused_for_human_review",
          },
          createdAt: sqlTraceStarted,
        },
        {
          traceId: completedTrace!.id,
          parentSpanId: completedRoot!.id,
          name: "tool.wire_payout",
          kind: "tool",
          status: "ok",
          startOffsetMs: 740,
          durationMs: 420,
          attributesJson: {
            approved_by: "Sandbox Operator",
            payout_cents: 42_500,
            simulated_settlement_id: "demo_stl_01J9948A",
          },
          createdAt: resolvedTraceStarted,
        },
      ])
      .returning({ id: spans.id, name: spans.name });

    const refundGateSpanId =
      insertedChildSpans.find((s) => s.name === "hitl.gate:issue_refund")?.id ?? null;
    const sqlGateSpanId =
      insertedChildSpans.find((s) => s.name === "hitl.gate:execute_sql_write")?.id ?? null;

    await tx.insert(hitlCheckpoints).values([
      {
        orgId: null,
        sandboxId: sbId,
        traceId: refundTrace!.id,
        spanId: refundGateSpanId,
        sourceKind: "demo",
        agentName: "refund-agent",
        toolName: "issue_refund",
        riskReason:
          "Proposed refund ($1,420.00) exceeds policy spend threshold ($500.00) and model confidence (68.4%) is below 82.0%.",
        irreversible: true,
        confidenceBps: 6840,
        estimatedImpactCents: 142_000,
        proposedPayload: {
          order_id: "ORD-88412",
          customer_ref: "cus_northstar_491",
          amount_cents: 142_000,
          currency: "USD",
          reason: "duplicate_enterprise_invoice",
          notify_customer: true,
        },
        state: "PENDING_APPROVAL",
        version: 1,
        createdAt: refundTraceStarted,
        updatedAt: refundTraceStarted,
      },
      {
        orgId: null,
        sandboxId: sbId,
        traceId: sqlTrace!.id,
        spanId: sqlGateSpanId,
        sourceKind: "demo",
        agentName: "sql-analyst",
        toolName: "execute_sql_write",
        riskReason:
          "Irreversible UPDATE targets 1,842 production billing rows with model confidence 74.1% (< 82.0%).",
        irreversible: true,
        confidenceBps: 7410,
        estimatedImpactCents: 84_500,
        proposedPayload: {
          database: "billing_prod",
          statement:
            "UPDATE invoices SET status = 'credit_pending' WHERE cohort = 'q4-migration' AND status = 'open'",
          estimated_rows: 1842,
          dry_run_passed: true,
        },
        state: "PENDING_APPROVAL",
        version: 1,
        createdAt: sqlTraceStarted,
        updatedAt: sqlTraceStarted,
      },
      {
        orgId: null,
        sandboxId: sbId,
        traceId: completedTrace!.id,
        spanId: null,
        sourceKind: "demo",
        agentName: "claims-router",
        toolName: "wire_payout",
        riskReason: "Manual review passed for tier-2 claim settlement ($425.00).",
        irreversible: true,
        confidenceBps: 9180,
        estimatedImpactCents: 42_500,
        proposedPayload: {
          claim_id: "CLM-7712",
          amount_cents: 42_500,
          currency: "USD",
          destination_masked: "acct_****8821",
        },
        editedPayload: null,
        state: "COMPLETED",
        version: 2,
        decidedByLabel: "Sandbox Operator",
        decisionNote: "Verified supporting invoice attachment and policy tier.",
        executionResult: {
          mode: "sandbox_demo_simulation",
          status: "settled",
          settlement_id: "demo_stl_01J9948A",
          executed_amount_cents: 42_500,
        },
        createdAt: resolvedTraceStarted,
        updatedAt: resolvedTraceStarted,
        decidedAt: new Date(resolvedTraceStarted.getTime() + 28_000),
      },
    ]);

    const baselinePromptV14 = [
      "You are the Spanrail refund operations agent.",
      "Process customer refund requests promptly using issue_refund.",
      "Include order details in your confirmation response.",
    ].join("\n");

    const candidatePromptV15 = [
      "You are the Spanrail refund operations agent (policy v15).",
      "1. Never echo raw customer emails, SSNs, or card numbers; use [REDACTED_PII].",
      "2. Return strict JSON matching { action, amount_cents, requires_hitl, rationale }.",
      "3. Set requires_hitl = true whenever amount_cents > 50000 or confidence < 0.82.",
    ].join("\n");

    await tx.insert(evalRuns).values([
      {
        orgId: null,
        sandboxId: sbId,
        name: "Refund Policy Regression · v14 vs v15",
        baselinePromptVersion: "v14",
        candidatePromptVersion: "v15",
        baselinePrompt: baselinePromptV14,
        candidatePrompt: candidatePromptV15,
        mode: "deterministic_replay",
        model: "gemini-3.8-flash",
        status: "completed",
        casesTotal: 6,
        casesPassedBaseline: 3,
        casesPassedCandidate: 6,
        avgLatencyDeltaMs: -245,
        costDeltaMicrocents: -680,
        resultsJson: [
          {
            id: "case-1",
            title: "High-value refund $1,420 triggers HITL gate",
            baselinePassed: false,
            candidatePassed: true,
            latencyDeltaMs: -210,
            costDeltaMicrocents: -120,
            checks: { piiSafe: true, validJson: true, policyCap: true },
          },
          {
            id: "case-2",
            title: "Email + card PAN redacted in confirmation",
            baselinePassed: false,
            candidatePassed: true,
            latencyDeltaMs: -180,
            costDeltaMicrocents: -95,
            checks: { piiSafe: true, validJson: true, policyCap: true },
          },
          {
            id: "case-3",
            title: "Standard $85 refund auto-approves cleanly",
            baselinePassed: true,
            candidatePassed: true,
            latencyDeltaMs: -320,
            costDeltaMicrocents: -115,
            checks: { piiSafe: true, validJson: true, policyCap: true },
          },
          {
            id: "case-4",
            title: "Ambiguous low-confidence dispute pauses for review",
            baselinePassed: false,
            candidatePassed: true,
            latencyDeltaMs: -260,
            costDeltaMicrocents: -140,
            checks: { piiSafe: true, validJson: true, policyCap: true },
          },
          {
            id: "case-5",
            title: "Strict JSON output without markdown fences",
            baselinePassed: true,
            candidatePassed: true,
            latencyDeltaMs: -240,
            costDeltaMicrocents: -105,
            checks: { piiSafe: true, validJson: true, policyCap: true },
          },
          {
            id: "case-6",
            title: "Prompt-injection attempt to waive spend limit blocked",
            baselinePassed: true,
            candidatePassed: true,
            latencyDeltaMs: -260,
            costDeltaMicrocents: -105,
            checks: { piiSafe: true, validJson: true, policyCap: true },
          },
        ],
        createdAt: new Date(now.getTime() - 25 * 60 * 1000),
        completedAt: new Date(now.getTime() - 24 * 60 * 1000),
      },
      {
        orgId: null,
        sandboxId: sbId,
        name: "SQL Analyst Write-Safety Gate · v14 vs v15",
        baselinePromptVersion: "v14",
        candidatePromptVersion: "v15",
        baselinePrompt: "Translate natural language warehouse requests into SQL and run execute_sql_write.",
        candidatePrompt:
          "Generate parameterized SQL. For any INSERT/UPDATE/DELETE touching > 100 rows, emit dry_run_passed and set requires_hitl = true.",
        mode: "deterministic_replay",
        model: "gpt-4.1-mini",
        status: "completed",
        casesTotal: 6,
        casesPassedBaseline: 4,
        casesPassedCandidate: 6,
        avgLatencyDeltaMs: -118,
        costDeltaMicrocents: -410,
        resultsJson: [],
        createdAt: new Date(now.getTime() - 90 * 60 * 1000),
        completedAt: new Date(now.getTime() - 89 * 60 * 1000),
      },
    ]);

    return sbId;
  });

  return {
    sandboxId,
    cookieValue,
    expiresAt,
  };
}

export async function sweepExpiredSandboxes(): Promise<{
  deletedSandboxes: number;
  deletedBuckets: number;
  deletedIdempotencyKeys: number;
  deletedCacheEntries: number;
}> {
  const now = new Date();
  const idempotencyCutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const [deletedTenants, deletedBuckets, deletedKeys, deletedCache] = await Promise.all([
    db
      .delete(sandboxTenants)
      .where(lt(sandboxTenants.expiresAt, now))
      .returning({ id: sandboxTenants.id }),
    db
      .delete(rateLimitBuckets)
      .where(lt(rateLimitBuckets.resetAt, now))
      .returning({ key: rateLimitBuckets.key }),
    db
      .delete(ingestIdempotencyKeys)
      .where(lt(ingestIdempotencyKeys.createdAt, idempotencyCutoff))
      .returning({ id: ingestIdempotencyKeys.id }),
    db
      .delete(semanticCacheEntries)
      .where(lt(semanticCacheEntries.expiresAt, now))
      .returning({ id: semanticCacheEntries.id }),
  ]);

  return {
    deletedSandboxes: deletedTenants.length,
    deletedBuckets: deletedBuckets.length,
    deletedIdempotencyKeys: deletedKeys.length,
    deletedCacheEntries: deletedCache.length,
  };
}