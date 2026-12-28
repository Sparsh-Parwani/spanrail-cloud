import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));

import { db, getPool } from "@/db";
import { evalTestCases, guardrailPolicies, hitlCheckpoints, orgBillingMeters, organization, rateLimitBuckets, spans, traces, user } from "@/db/schema";
import { listCustomEvalCases } from "@/dal/eval-cases";
import { executePromptDiffEval, runEvalRequestSchema } from "@/dal/evals";
import { ensureOrgDefaults } from "@/dal/org";
import { reserveAiBudget } from "@/dal/ai-budget";
import { CheckpointExpiredError, decideHitlCheckpoint, expireHitlCheckpoints, getHitlCheckpointsDelta } from "@/dal/hitl";
import { ensureTenantWebhookSigningSecret } from "@/dal/settings";
import { openValue } from "@/lib/sealed-value";
import { getTraceWithSpans, ingestTraceBatch, QuotaExceededError, reserveOrgTraceQuota } from "@/dal/traces";
import type { OrgWorkspaceContext } from "@/dal/context";

const orgIds: string[] = [];
async function workspace(): Promise<OrgWorkspaceContext> {
  const orgId = `test_${crypto.randomUUID()}`;
  orgIds.push(orgId);
  await db.insert(organization).values({ id: orgId, name: "Sparsh Parwani test", slug: orgId });
  await ensureOrgDefaults(orgId);
  await db.insert(user).values({ id: orgId, name: "Sparsh Parwani", email: `${orgId}@example.test` });
  return { kind: "org", orgId, tenantKey: `org:${orgId}`, orgName: "Test", orgSlug: orgId, role: "admin", userId: orgId, userEmail: "test@example.test", userName: "Sparsh Parwani" };
}

const payload = (externalTraceId: string = crypto.randomUUID()) => ({ externalTraceId, serviceName: "test", model: "test", provider: "custom", latencyMs: 20, spans: [{ name: "test", kind: "tool", durationMs: 20 }] });
async function checkpoint(ctx: OrgWorkspaceContext, expiresAt?: Date) {
  const ingested = await ingestTraceBatch({ target: ctx, rawPayload: payload() });
  const [cp] = await db.insert(hitlCheckpoints).values({ orgId: ctx.orgId, traceId: ingested.traceIds[0]!, sourceKind: "sdk", confidenceBps: 7500, agentName: "test", toolName: "refund", riskReason: "Test approval", proposedPayload: { amount_cents: 142000 }, expiresAt }).returning();
  return cp!;
}

beforeAll(async () => { await migrate(db, { migrationsFolder: "./drizzle" }); });
afterAll(async () => {
  for (const orgId of orgIds) {
    await db.delete(organization).where(eq(organization.id, orgId));
    await db.delete(user).where(eq(user.id, orgId));
  }
  await getPool().end();
});

describe("actual PostgreSQL constraints and recovery", () => {
  it("skips locked expiry rows and reconciles them after the competing writer releases", async () => {
    const ctx = await workspace();
    const locked = await checkpoint(ctx, new Date(Date.now() - 1));
    const other = await checkpoint(ctx, new Date(Date.now() - 1));
    let acquired!: () => void;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { acquired = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    const writer = db.transaction(async (tx) => {
      await tx.select().from(hitlCheckpoints).where(eq(hitlCheckpoints.id, locked.id)).for("update");
      acquired();
      await held;
    });
    await ready;
    try {
      await expireHitlCheckpoints(ctx);
      const rows = await db.select().from(hitlCheckpoints).where(eq(hitlCheckpoints.orgId, ctx.orgId));
      expect(rows.find((row) => row.id === locked.id)!.state).toBe("PENDING_APPROVAL");
      expect(rows.find((row) => row.id === other.id)!.state).toBe("EXPIRED");
    } finally { release(); await writer; }
    await expireHitlCheckpoints(ctx);
    const [saved] = await db.select().from(hitlCheckpoints).where(eq(hitlCheckpoints.id, locked.id));
    expect(saved!.state).toBe("EXPIRED");
  });

  it("does not advance the cursor past a concurrent uncommitted tenant change", async () => {
    const ctx = await workspace(); const first = await checkpoint(ctx); const second = await checkpoint(ctx);
    const cursor = second.changeSeq;
    let changed!: () => void; let release!: () => void;
    const ready = new Promise<void>((resolve) => { changed = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    const earlier = db.transaction(async (tx) => {
      await tx.update(hitlCheckpoints).set({ decisionNote: "earlier" }).where(eq(hitlCheckpoints.id, first.id));
      changed(); await held;
    });
    await ready;
    const later = db.update(hitlCheckpoints).set({ decisionNote: "later" }).where(eq(hitlCheckpoints.id, second.id)).execute();
    try { expect(await getHitlCheckpointsDelta(ctx, cursor)).toEqual([]); }
    finally { release(); }
    await Promise.all([earlier, later]);
    expect((await getHitlCheckpointsDelta(ctx, cursor)).map((item) => item.id)).toEqual([first.id, second.id]);
  });
  it("executes exactly the newest 24 displayed custom cases with stable equal-time ordering", async () => {
    const ctx = await workspace();
    const createdAt = new Date("2026-12-16T12:00:00Z");
    await db.insert(evalTestCases).values(Array.from({ length: 25 }, (_, index) => ({
      orgId: ctx.orgId, title: `Isolated case ${index}`, userInput: "Refund the order", createdAt,
    })));
    const displayed = await listCustomEvalCases(ctx);
    expect(displayed).toHaveLength(24);
    expect(displayed.map((item) => item.id)).toEqual(displayed.map((item) => item.id).sort().reverse());
    const run = await executePromptDiffEval(ctx, runEvalRequestSchema.parse({
      baselinePrompt: "Process refund requests", candidatePrompt: "Return json with requires_hitl and redact PII", mode: "deterministic",
    }), () => {});
    expect(run!.results.slice(6).map((item) => item.id)).toEqual(displayed.map((item) => item.id));
  });

  it("accepts a decision before its deadline and refuses it after the database deadline", async () => {
    const ctx = await workspace();
    const live = await checkpoint(ctx, new Date(Date.now() + 60_000));
    expect((await decideHitlCheckpoint(ctx, { checkpointId: live.id, expectedVersion: 1, decision: "approve" })).checkpoint.state).toBe("APPROVED");
    const due = await checkpoint(ctx);
    await db.update(hitlCheckpoints).set({ expiresAt: sql`clock_timestamp()` }).where(eq(hitlCheckpoints.id, due.id));
    await expect(decideHitlCheckpoint(ctx, { checkpointId: due.id, expectedVersion: 1, decision: "approve" })).rejects.toBeInstanceOf(CheckpointExpiredError);
  });
  it("allows exactly one concurrent decision and records no external execution", async () => {
    const ctx = await workspace(); const cp = await checkpoint(ctx, new Date(Date.now() + 60_000));
    const before = await db.select().from(spans).where(eq(spans.traceId, cp.traceId));
    const outcomes = await Promise.allSettled(["approve", "reject"].map((decision) => decideHitlCheckpoint(ctx, { checkpointId: cp.id, expectedVersion: 1, decision: decision as "approve" | "reject" })));
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const [saved] = await db.select().from(hitlCheckpoints).where(eq(hitlCheckpoints.id, cp.id));
    expect(saved!.executionResult).toBeNull();
    expect(saved!.version).toBe(2);
    expect(await db.select().from(spans).where(eq(spans.traceId, cp.traceId))).toHaveLength(before.length);
  });

  it("rejects overdue decisions without relying on SDK polling", async () => {
    const ctx = await workspace(); const cp = await checkpoint(ctx, new Date(Date.now() - 1));
    await expect(decideHitlCheckpoint(ctx, { checkpointId: cp.id, expectedVersion: 1, decision: "approve" })).rejects.toBeInstanceOf(CheckpointExpiredError);
    const [saved] = await db.select().from(hitlCheckpoints).where(eq(hitlCheckpoints.id, cp.id));
    expect(saved!.state).toBe("EXPIRED");
  });

  it("reserves the last quota slot once and rolls back the losing trace", async () => {
    const ctx = await workspace();
    await db.update(orgBillingMeters).set({ monthlyTraceLimit: 1, tracesUsedPeriod: 0 }).where(eq(orgBillingMeters.orgId, ctx.orgId));
    const results = await Promise.allSettled([1, 2].map(() => ingestTraceBatch({ target: ctx, rawPayload: payload() })));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await db.select().from(traces).where(eq(traces.orgId, ctx.orgId))).toHaveLength(1);
    await expect(db.transaction((tx) => reserveOrgTraceQuota(tx, ctx.orgId, 1))).rejects.toBeInstanceOf(QuotaExceededError);
  });

  it("deduplicates concurrent idempotent ingestion at the SQL constraint", async () => {
    const ctx = await workspace(); const input = payload();
    const results = await Promise.all([1, 2].map(() => ingestTraceBatch({ target: ctx, rawPayload: input, idempotencyKey: "same-request" })));
    expect(results.map((result) => result.insertedCount).sort()).toEqual([0, 1]);
    expect(results[0]!.traceIds).toEqual(results[1]!.traceIds);
  });

  it("keeps late OTLP parents/new spans, overlapping retries, timing and usage", async () => {
    const ctx = await workspace(); const externalTraceId = `otlp_${crypto.randomUUID()}`;
    const parent = crypto.randomUUID(); const child = crypto.randomUUID();
    const send = (start: string, incoming: unknown[]) => ingestTraceBatch({ target: ctx, incremental: true, rawPayload: { ...payload(externalTraceId), startedAt: start, spans: incoming } });
    const childSpan = { id: child, parentSpanId: parent, name: "child", kind: "llm", durationMs: 10, tokensIn: 10, tokensOut: 20 };
    const first = await send("2026-12-16T12:00:00.020Z", [childSpan]);
    await send("2026-12-16T12:00:00.000Z", [{ id: parent, name: "parent", kind: "tool", durationMs: 50 }, { ...childSpan, startOffsetMs: 20 }]);
    const detail = await getTraceWithSpans(ctx, first.traceIds[0]!);
    expect(detail!.spans).toHaveLength(2);
    const savedChild = detail!.spans.find((span) => span.name === "child")!;
    expect(savedChild.parentSpanId).toBe(detail!.spans.find((span) => span.name === "parent")!.id);
    expect(savedChild.startOffsetMs).toBe(20);
    expect(detail!.trace.tokensIn).toBe(10);
    expect(detail!.trace.tokensOut).toBe(20);
    expect(detail!.trace.latencyMs).toBe(50);
    const foreign = await workspace();
    expect(await getTraceWithSpans(foreign, first.traceIds[0]!)).toBeNull();
  });

  it("drains bursts beyond one cursor page and resumes after an interrupted page", async () => {
    const ctx = await workspace(); const cp = await checkpoint(ctx);
    await db.insert(hitlCheckpoints).values(Array.from({ length: 64 }, () => ({ orgId: ctx.orgId, traceId: cp.traceId, agentName: "test", confidenceBps: 7500, toolName: "test", riskReason: "test", proposedPayload: {} })));
    const first = await getHitlCheckpointsDelta(ctx, 0);
    expect(first).toHaveLength(50);
    const resumed = await getHitlCheckpointsDelta(ctx, first[9]!.changeSeq);
    expect(resumed[0]!.id).toBe(first[10]!.id);
    const rest = await getHitlCheckpointsDelta(ctx, first[49]!.changeSeq);
    expect(new Set([...first, ...rest].map((item) => item.id)).size).toBe(65);
  });

  it("returns the single committed webhook secret under concurrent initialization", async () => {
    const ctx = await workspace();
    await db.update(guardrailPolicies).set({ webhookSigningSecret: null }).where(eq(guardrailPolicies.orgId, ctx.orgId));
    const secrets = await Promise.all(Array.from({ length: 8 }, () => ensureTenantWebhookSigningSecret(ctx)));
    expect(new Set(secrets).size).toBe(1);
    const [saved] = await db.select().from(guardrailPolicies).where(eq(guardrailPolicies.orgId, ctx.orgId));
    const context = { purpose: "workspace-signing", tenantKey: ctx.tenantKey, rowId: saved!.id } as const;
    expect(saved!.webhookSigningSecret).not.toContain(secrets[0]);
    expect(openValue(saved!.webhookSigningSecret!, context)).toBe(secrets[0]);
  });

  it("does not debit the global pool for exhausted tenant reservations", async () => {
    const ctx = await workspace(); const day = new Date().toISOString().slice(0, 10);
    await db.insert(rateLimitBuckets).values({ key: `org_gemini_daily:${ctx.orgId}:${day}`, count: 5, resetAt: new Date(Date.now() + 86400000) });
    const key = `global_gemini_daily:${day}`;
    const read = () => db.select().from(rateLimitBuckets).where(eq(rateLimitBuckets.key, key));
    const before = await read();
    const outcomes = await Promise.all(Array.from({ length: 10 }, () => reserveAiBudget(ctx, 1)));
    expect(outcomes.every((result) => !result.allowed)).toBe(true);
    expect(await read()).toEqual(before);
    await db.delete(rateLimitBuckets).where(and(sql`${rateLimitBuckets.key} LIKE ${`org_gemini_daily:${ctx.orgId}:%`}`));
  });
});
