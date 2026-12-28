import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import dns from "node:dns/promises";
import { eq, like, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn(), updateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
}));

import { GET as readApproval } from "@/app/api/v1/hitl/checkpoints/[id]/route";
import { POST as createApproval } from "@/app/api/v1/hitl/checkpoints/route";
import { POST as sendOtlp } from "@/app/api/v1/otlp/v1/traces/route";
import { POST as sendTraces } from "@/app/api/v1/traces/route";
import type { OrgWorkspaceContext } from "@/dal/context";
import { db } from "@/db";
import { hitlCheckpoints, hitlDeliveries, rateLimitBuckets, sandboxTenants, traces } from "@/db/schema";
import { promoteTraceToEvalCase } from "@/dal/eval-cases";
import { decideHitlCheckpoint, listHitlCheckpoints } from "@/dal/hitl";
import { expireOverdueEverywhere, MAX_ATTEMPTS, sendDueMessages, type WebhookSender } from "@/dal/hitl-messages";
import { getTraceWithSpans, ingestTraceBatch, queryTracesPage } from "@/dal/traces";
import { apiRequest, approvalBody, cleanUp, createApiKey, createWorkspace } from "./helpers";

const PATH = "/api/v1/hitl/checkpoints";

async function request(key: string, extra: Record<string, unknown> = {}) {
  const response = await createApproval(apiRequest(PATH, { key, body: approvalBody(extra) }));
  expect(response.status).toBe(201);
  return (await response.json()) as { checkpointId: string; traceId: string };
}
const decide = (ctx: OrgWorkspaceContext, checkpointId: string, decision: "approve" | "edit_approve" | "reject" = "approve") =>
  decideHitlCheckpoint(ctx, { checkpointId, expectedVersion: 1, decision, editedPayload: decision === "edit_approve" ? { amount_cents: 45_000 } : null });
const read = async (key: string, id: string) =>
  (await readApproval(apiRequest(`${PATH}/${id}`, { key }), { params: Promise.resolve({ id }) })).json();
const send = async (key: string, trace: Record<string, unknown>) => {
  const response = await sendTraces(apiRequest("/api/v1/traces", { key, body: { serviceName: "worker", model: "test", provider: "custom", latencyMs: 20, ...trace } }));
  expect(response.status).toBe(201);
  return (await response.json()) as { traceIds: string[]; insertedCount: number; linkedCheckpointIds: string[] };
};

beforeAll(async () => { await migrate(db, { migrationsFolder: "./drizzle" }); });
afterAll(cleanUp);

describe("creating an approval request", () => {
  it("answers 400 with the reason when the payload is over 16 KB or nested too deep", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const large = await createApproval(apiRequest(PATH, { key, body: approvalBody({ proposedPayload: { note: "x".repeat(20_000) } }) }));
    expect(large.status).toBe(400);
    expect(await large.json()).toEqual({ error: "proposedPayload exceeds 16 KB limit.", code: "INVALID_PAYLOAD" });

    const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    const nested = await createApproval(apiRequest(PATH, { key, body: approvalBody({ proposedPayload: deep }) }));
    expect(nested.status).toBe(400);
    expect((await nested.json()).code).toBe("INVALID_PAYLOAD");
    expect(await db.select().from(hitlCheckpoints).where(eq(hitlCheckpoints.orgId, ctx.orgId))).toHaveLength(0);
  });

  it("keeps a missing confidence and amount empty, and a real zero as zero", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    expect((await createApproval(apiRequest(PATH, { key, body: approvalBody() }))).status).toBe(201);
    expect((await createApproval(apiRequest(PATH, { key, body: approvalBody({ confidenceBps: 0, estimatedImpactCents: 0 }) }))).status).toBe(201);
    const [zero, empty] = await listHitlCheckpoints(ctx);
    expect(empty).toMatchObject({ confidenceBps: null, estimatedImpactCents: null });
    expect(zero).toMatchObject({ confidenceBps: 0, estimatedImpactCents: 0 });
    const [saved] = await db.select().from(traces).where(eq(traces.id, empty!.traceId));
    expect(saved!.confidenceBps).toBeNull();
  });
});

describe("asking twice", () => {
  const ask = (key: string, idempotencyKey: string, extra: Record<string, unknown> = {}) =>
    createApproval(apiRequest(PATH, { key, body: approvalBody(extra), headers: { "idempotency-key": idempotencyKey } }));
  const saved = (ctx: OrgWorkspaceContext) => db.select().from(hitlCheckpoints).where(eq(hitlCheckpoints.orgId, ctx.orgId));

  it("with the same key at the same moment makes one request", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const answers = await Promise.all([ask(key, "refund-1"), ask(key, "refund-1"), ask(key, "refund-1")]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 200, 201]);
    const bodies = await Promise.all(answers.map((answer) => answer.json()));
    expect(new Set(bodies.map((body) => body.checkpointId)).size).toBe(1);
    expect(bodies.filter((body) => body.deduplicated)).toHaveLength(2);
    expect(await saved(ctx)).toHaveLength(1);

    await decide(ctx, bodies[0].checkpointId);
    expect(await (await ask(key, "refund-1")).json()).toMatchObject({ checkpointId: bodies[0].checkpointId, state: "APPROVED" });
  });

  it("with the same key for something else is refused, and other keys and workspaces are separate", async () => {
    const ctx = await createWorkspace();
    const other = await createWorkspace();
    const key = await createApiKey(ctx);
    expect((await ask(key, "refund-1")).status).toBe(201);
    const conflict = await ask(key, "refund-1", { proposedPayload: { amount_cents: 1 } });
    expect(conflict.status).toBe(422);
    expect((await conflict.json()).code).toBe("IDEMPOTENCY_CONFLICT");
    expect((await ask(key, "refund-2")).status).toBe(201);
    expect((await ask(await createApiKey(other), "refund-1")).status).toBe(201);
    expect((await ask(key, "x".repeat(256))).status).toBe(400);
    expect(await saved(ctx)).toHaveLength(2);
    expect(await saved(other)).toHaveLength(1);
  });

  it("counts as the same request when only the order of the fields differs", async () => {
    const key = await createApiKey(await createWorkspace());
    expect((await ask(key, "refund-1", { proposedPayload: { a: 1, b: { c: 2, d: [3, 4] } } })).status).toBe(201);
    expect((await ask(key, "refund-1", { proposedPayload: { b: { d: [3, 4], c: 2 }, a: 1 } })).status).toBe(200);
    expect((await ask(key, "refund-1", { proposedPayload: { a: 1, b: { c: 2, d: [4, 3] } } })).status).toBe(422);
  });

  it("does not depend on a second lookup of the callback address", async () => {
    const key = await createApiKey(await createWorkspace());
    const lookup = vi.spyOn(dns, "lookup").mockResolvedValueOnce([{ address: "1.1.1.1", family: 4 }] as never).mockRejectedValue(new Error("down"));
    try {
      const callback = { callbackUrl: "https://hooks.example.test/spanrail" };
      expect((await ask(key, "refund-1", callback)).status).toBe(201);
      expect((await ask(key, "refund-1", callback)).status).toBe(200);
      const unknown = await ask(key, "refund-2", callback);
      expect(unknown.status).toBe(503);
      expect(unknown.headers.get("retry-after")).toBe("2");
      expect((await unknown.json()).code).toBe("CALLBACK_LOOKUP_FAILED");
    } finally {
      lookup.mockRestore();
    }
  });

  it("joins the trace a run has already sent under the same trace ID", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const sent = await send(key, { externalTraceId: "tr_run_1" });
    expect((await request(key, { externalTraceId: "tr_run_1" })).traceId).toBe(sent.traceIds[0]);
  });
});

describe("a key over its limit", () => {
  it("gets a 429 that says when to try again, while a wrong key still gets a 401", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const { checkpointId } = await request(key);
    await db.update(rateLimitBuckets).set({ count: 120 }).where(like(rateLimitBuckets.key, "api_key:%"));

    const approval = { params: Promise.resolve({ id: checkpointId }) };
    const answers = [
      await readApproval(apiRequest(`${PATH}/${checkpointId}`, { key }), approval),
      await createApproval(apiRequest(PATH, { key, body: approvalBody() })),
      await sendTraces(apiRequest("/api/v1/traces", { key, body: {} })),
      await sendOtlp(apiRequest("/api/v1/otlp/v1/traces", { key, body: {} })),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(429);
      const seconds = Number(answer.headers.get("retry-after"));
      expect(seconds).toBeGreaterThan(0);
      expect(seconds).toBeLessThanOrEqual(60);
      expect(await answer.json()).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: seconds });
    }
    const wrong = await readApproval(apiRequest(`${PATH}/${checkpointId}`, { key: `${key}x` }), approval);
    expect(wrong.status).toBe(401);

    await db.update(rateLimitBuckets).set({ resetAt: new Date(0) }).where(like(rateLimitBuckets.key, "api_key:%"));
    expect((await readApproval(apiRequest(`${PATH}/${checkpointId}`, { key }), approval)).status).toBe(200);
  });
});

describe("the worker's result", () => {
  it.each([
    ["approve", "ok", "APPROVED", "succeeded", "ok"],
    ["edit_approve", "error", "EDITED_APPROVED", "failed", "error"],
  ] as const)("after %s, a trace with status %s reaches the request", async (decision, status, state, workerStatus, requestStatus) => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const { checkpointId, traceId } = await request(key);
    expect((await getTraceWithSpans(ctx, traceId))!.trace.status).toBe("pending_approval");

    await decide(ctx, checkpointId, decision);
    const settled = (await getTraceWithSpans(ctx, traceId))!;
    expect(settled.trace.status).toBe("ok");
    expect(settled.spans[0]).toMatchObject({ status: "ok", attributes: { decision, tool: "issue_refund" } });
    expect(await read(key, checkpointId)).toMatchObject({ state, workerStatus: null, workerTraceId: null });

    const sent = await send(key, { status, checkpointId });
    expect(sent.linkedCheckpointIds).toEqual([checkpointId]);
    expect(await read(key, checkpointId)).toMatchObject({ state, workerStatus, workerTraceId: sent.traceIds[0] });
    const [shown] = await listHitlCheckpoints(ctx);
    expect(shown).toMatchObject({ workerStatus, workerTraceId: sent.traceIds[0] });
    expect((await getTraceWithSpans(ctx, traceId))!.trace.status).toBe(requestStatus);
  });

  it("closes the trace of a rejected request", async () => {
    const ctx = await createWorkspace();
    const { checkpointId, traceId } = await request(await createApiKey(ctx));
    await decide(ctx, checkpointId, "reject");
    expect((await getTraceWithSpans(ctx, traceId))!).toMatchObject({ trace: { status: "blocked" }, spans: [{ status: "blocked" }] });
  });

  it("lets a retried worker replace a failure, but keeps a success", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const { checkpointId } = await request(key);
    await decide(ctx, checkpointId);
    await send(key, { status: "error", checkpointId });
    const second = await send(key, { status: "ok", checkpointId });
    await send(key, { status: "error", checkpointId });
    expect(await read(key, checkpointId)).toMatchObject({ workerStatus: "succeeded", workerTraceId: second.traceIds[0] });
  });

  it("takes the result of the tool call, not of the whole run", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const { checkpointId } = await request(key);
    await decide(ctx, checkpointId);
    await send(key, { status: "error", spans: [{ name: "tool.issue_refund", kind: "tool", status: "ok", attributes: { "spanrail.checkpoint_id": checkpointId } }] });
    expect(await read(key, checkpointId)).toMatchObject({ workerStatus: "succeeded" });
  });

  it("reads the result from an OpenTelemetry span", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const { checkpointId } = await request(key);
    await decide(ctx, checkpointId);
    const startNs = Date.now() * 1_000_000;
    const answer = await sendOtlp(apiRequest("/api/v1/otlp/v1/traces", { key, body: { resourceSpans: [{ scopeSpans: [{ spans: [{
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736", spanId: "00f067aa0ba902b7", name: "tool.issue_refund",
      startTimeUnixNano: String(startNs), endTimeUnixNano: String(startNs + 20_000_000), status: { code: 2 },
      attributes: [{ key: "spanrail.checkpoint_id", value: { stringValue: checkpointId } }],
    }] }] }] } }));
    expect(answer.status).toBe(200);
    expect((await answer.json()).spanrail.linkedCheckpointIds).toEqual([checkpointId]);
    expect(await read(key, checkpointId)).toMatchObject({ workerStatus: "failed" });
  });

  it("ignores a report for a request that is undecided, rejected or in another workspace", async () => {
    const ctx = await createWorkspace();
    const other = await createWorkspace();
    const key = await createApiKey(ctx);
    const otherKey = await createApiKey(other);
    const { checkpointId } = await request(key);
    expect((await send(key, { checkpointId })).linkedCheckpointIds).toEqual([]);
    await decide(ctx, checkpointId);
    expect((await send(otherKey, { checkpointId })).linkedCheckpointIds).toEqual([]);
    expect(await read(key, checkpointId)).toMatchObject({ workerStatus: null });
    const rejected = await request(key);
    await decide(ctx, rejected.checkpointId, "reject");
    expect((await send(key, { checkpointId: rejected.checkpointId })).linkedCheckpointIds).toEqual([]);
  });

  it("fills the request's own trace when a worker without checkpointId sends the same trace ID", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const externalTraceId = "tr_worker_run_1";
    const { checkpointId, traceId } = await request(key, { externalTraceId });
    await decide(ctx, checkpointId);
    const sent = await send(key, { externalTraceId, tokensIn: 12, spans: [{ name: "tool.issue_refund", kind: "tool", durationMs: 20 }] });
    expect(sent).toMatchObject({ insertedCount: 0, traceIds: [traceId], linkedCheckpointIds: [checkpointId] });
    const detail = (await getTraceWithSpans(ctx, traceId))!;
    expect(detail.trace).toMatchObject({ status: "ok", serviceName: "worker", model: "test", tokensIn: 12 });
    expect(detail.spans.map((span) => span.name).sort()).toEqual(["hitl.gate:issue_refund", "tool.issue_refund"]);
    expect(await read(key, checkpointId)).toMatchObject({ workerStatus: "succeeded", workerTraceId: traceId });
  });

  it("keeps the failure of a run that ended before the decision", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const { checkpointId, traceId } = await request(key, { externalTraceId: "tr_failed_run" });
    await send(key, { externalTraceId: "tr_failed_run", status: "error" });
    await decide(ctx, checkpointId);
    expect((await getTraceWithSpans(ctx, traceId))!.trace.status).toBe("error");
  });

  it("is saved although a decision needs the same two locks in the other order", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const waiting = await request(key, { externalTraceId: "tr_locks" });
    const approved = await request(key);
    await decide(ctx, approved.checkpointId);
    let report: ReturnType<typeof send> | undefined;
    await db.transaction(async (tx) => {
      // Takes the workspace's sequence lock, as a decision does.
      await tx.update(hitlCheckpoints).set({ updatedAt: new Date() }).where(eq(hitlCheckpoints.id, waiting.checkpointId));
      report = send(key, { externalTraceId: "tr_locks", checkpointId: approved.checkpointId });
      report.catch(() => undefined);
      for (let blocked = false; !blocked; ) {
        const { rows } = await db.execute(sql`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'
          AND wait_event = 'advisory' AND datname = current_database() AND query ILIKE 'update "hitl_checkpoints"%'`);
        blocked = rows.length > 0;
      }
      // A new request on this trace is still possible meanwhile.
      await tx.execute(sql`SELECT 1 FROM traces WHERE id = ${waiting.traceId}::uuid FOR KEY SHARE NOWAIT`);
      await tx.update(traces).set({ status: "pending_approval" }).where(eq(traces.id, waiting.traceId));
    });
    expect((await report!).linkedCheckpointIds).toEqual([approved.checkpointId]);
    expect(await read(key, approved.checkpointId)).toMatchObject({ workerStatus: "succeeded" });
  });
});

describe("the message to the requester's server", () => {
  const callback = { callbackUrl: "https://1.1.1.1/hook", callbackSecret: "integration-signing-key" };
  const deliveryOf = async (checkpointId: string) =>
    (await db.select().from(hitlDeliveries).where(eq(hitlDeliveries.checkpointId, checkpointId)))[0]!;
  const makeDue = (checkpointId: string) =>
    db.update(hitlDeliveries).set({ nextAttemptAt: new Date(0) }).where(eq(hitlDeliveries.checkpointId, checkpointId));
  const makeOverdue = (checkpointId: string) =>
    db.update(hitlCheckpoints).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(hitlCheckpoints.id, checkpointId));

  it("is saved with the decision, kept after a failure and sent again later", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const { checkpointId } = await request(key, callback);
    await decide(ctx, checkpointId, "edit_approve");
    expect(await deliveryOf(checkpointId)).toMatchObject({ event: "decided", status: "pending", attempts: 0 });

    const down = vi.fn<WebhookSender>(async () => ({ result: "retry", error: "no_response" }));
    expect(await sendDueMessages({ checkpointId, send: down })).toBe(1);
    const waiting = await deliveryOf(checkpointId);
    expect(waiting).toMatchObject({ status: "pending", attempts: 1, lastError: "no_response" });
    expect(waiting.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30_000);
    expect(await read(key, checkpointId)).toMatchObject({ webhookStatus: "retrying" });
    expect(await sendDueMessages({ checkpointId, send: down })).toBe(0);

    await makeDue(checkpointId);
    const up = vi.fn<WebhookSender>(async () => ({ result: "delivered" }));
    // Two servers at once still send it once.
    await Promise.all([sendDueMessages({ checkpointId, send: up }), sendDueMessages({ checkpointId, send: up })]);
    expect(up).toHaveBeenCalledTimes(1);
    expect(up.mock.calls[0]![0]).toMatchObject({
      ...{ callbackUrl: callback.callbackUrl, signingSecret: callback.callbackSecret },
      payload: { event: "hitl.checkpoint.decided", deliveryId: waiting.id, checkpointId, decision: "edit_approve", state: "EDITED_APPROVED", editedPayload: { amount_cents: 45_000 } },
      headers: { "X-Spanrail-Delivery": waiting.id },
    });
    expect(await deliveryOf(checkpointId)).toMatchObject({ status: "delivered", attempts: 2, lastError: null });
    expect(await read(key, checkpointId)).toMatchObject({ webhookStatus: "delivered" });
  });

  it("is given up after the last try, and at once for an address that is not allowed", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const first = await request(key, callback);
    await decide(ctx, first.checkpointId);
    await db.update(hitlDeliveries).set({ attempts: MAX_ATTEMPTS - 1 }).where(eq(hitlDeliveries.checkpointId, first.checkpointId));
    await sendDueMessages({ checkpointId: first.checkpointId, send: async () => ({ result: "retry", error: "bad_status" }) });
    expect(await deliveryOf(first.checkpointId)).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
    expect(await read(key, first.checkpointId)).toMatchObject({ webhookStatus: "failed" });

    const second = await request(key, callback);
    await decide(ctx, second.checkpointId);
    await sendDueMessages({ checkpointId: second.checkpointId, send: async () => ({ result: "blocked", error: "unsafe_url" }) });
    expect(await deliveryOf(second.checkpointId)).toMatchObject({ status: "blocked", attempts: 1 });
  });

  it("tells the requester about an expiry without anyone opening the queue", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const { checkpointId, traceId } = await request(key, callback);
    await makeOverdue(checkpointId);
    expect(await expireOverdueEverywhere()).toBeGreaterThanOrEqual(1);

    const [row] = await db.select().from(hitlCheckpoints).where(eq(hitlCheckpoints.id, checkpointId));
    expect(row!.state).toBe("EXPIRED");
    expect((await getTraceWithSpans(ctx, traceId))!).toMatchObject({ trace: { status: "blocked" }, spans: [{ status: "blocked" }] });
    const send = vi.fn<WebhookSender>(async () => ({ result: "delivered" }));
    await sendDueMessages({ checkpointId, send });
    expect(send.mock.calls[0]![0].payload).toMatchObject({ event: "hitl.checkpoint.expired", decision: null, state: "EXPIRED" });
  });

  it("stays delivered when an older, slower try ends later", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const { checkpointId } = await request(key, callback);
    await decide(ctx, checkpointId);
    let started = () => {};
    let finish = () => {};
    const running = new Promise<void>((resolve) => { started = resolve; });
    const released = new Promise<void>((resolve) => { finish = resolve; });
    const slow = sendDueMessages({ checkpointId, send: async () => { started(); await released; return { result: "retry", error: "no_response" }; } });
    await running;
    await makeDue(checkpointId);
    await sendDueMessages({ checkpointId, send: async () => ({ result: "delivered" }) });
    finish();
    await slow;
    expect(await deliveryOf(checkpointId)).toMatchObject({ status: "delivered", attempts: 2, lastError: null });
    expect(await read(key, checkpointId)).toMatchObject({ webhookStatus: "delivered" });
  });

  it("does not wait behind the many messages of another workspace", async () => {
    await db.update(hitlDeliveries).set({ nextAttemptAt: new Date(Date.now() + 86_400_000) });
    const [busy, quiet] = [await createWorkspace(), await createWorkspace()];
    const busyKey = await createApiKey(busy);
    const crowd = [];
    for (let count = 0; count < 4; count += 1) crowd.push(await request(busyKey, callback));
    const single = await request(await createApiKey(quiet), callback);
    for (const { checkpointId } of [...crowd, single]) await db.insert(hitlDeliveries).values({ checkpointId, event: "expired" });
    for (const { checkpointId } of crowd) await makeDue(checkpointId);
    const sent: unknown[] = [];
    expect(await sendDueMessages({ send: async ({ payload }) => { sent.push(payload.checkpointId); return { result: "delivered" }; } })).toBe(3);
    expect(sent).toContain(single.checkpointId);
  });

  it("is tried once for a demo workspace", async () => {
    const ctx = await createWorkspace();
    const { checkpointId } = await request(await createApiKey(ctx), callback);
    const [sandbox] = await db.insert(sandboxTenants).values({ tokenHash: ctx.orgId, expiresAt: new Date(Date.now() + 60_000) }).returning();
    try {
      await db.update(hitlCheckpoints).set({ orgId: null, sandboxId: sandbox!.id, callbackSecret: null }).where(eq(hitlCheckpoints.id, checkpointId));
      await db.insert(hitlDeliveries).values({ checkpointId, event: "expired" });
      await sendDueMessages({ checkpointId, send: async () => ({ result: "retry", error: "no_response" }) });
      expect(await deliveryOf(checkpointId)).toMatchObject({ status: "failed", attempts: 1 });
    } finally {
      await db.delete(sandboxTenants).where(eq(sandboxTenants.id, sandbox!.id));
    }
  });

  it("is not saved for a request without a callback URL", async () => {
    const ctx = await createWorkspace();
    const { checkpointId } = await request(await createApiKey(ctx));
    await makeOverdue(checkpointId);
    await expireOverdueEverywhere();
    expect(await deliveryOf(checkpointId)).toBeUndefined();
  });
});

describe("a trace without a confidence", () => {
  const trace = { serviceName: "test", model: "test", provider: "custom", latencyMs: 20 };

  it("reads back as not given in the list, the detail view and an evaluation case", async () => {
    const ctx = await createWorkspace();
    const { traceIds } = await ingestTraceBatch({ target: ctx, rawPayload: trace });
    expect((await queryTracesPage(ctx, {})).items[0]!.confidenceBps).toBeNull();
    expect((await getTraceWithSpans(ctx, traceIds[0]!))!.trace.confidenceBps).toBeNull();
    const evalCase = await promoteTraceToEvalCase(ctx, traceIds[0]!);
    expect(evalCase.userInput).toContain("confidence not given, impact not given");
    expect(evalCase.amountCents).toBe(0);
  });

  it("uses the amount on the approval gate for an evaluation case", async () => {
    const ctx = await createWorkspace();
    const { traceIds } = await ingestTraceBatch({ target: ctx, rawPayload: { ...trace, confidenceBps: 7120, status: "pending_approval",
      spans: [{ name: "hitl.gate:wire", kind: "hitl", attributes: { estimated_impact_cents: 285_000 } }] } });
    const evalCase = await promoteTraceToEvalCase(ctx, traceIds[0]!);
    expect(evalCase.userInput).toContain("confidence 71.2%, impact $2850.00");
    expect(evalCase.amountCents).toBe(285_000);
  });
});
