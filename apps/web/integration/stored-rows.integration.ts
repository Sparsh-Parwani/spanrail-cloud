import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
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
import { decideHitlCheckpoint, listHitlCheckpoints } from "@/dal/hitl";
import { sendDueMessages, type WebhookSender } from "@/dal/hitl-messages";
import {
  ensureTenantWebhookSigningSecret,
  listOrgMembersAndKeys,
  rotateTenantWebhookSigningSecret,
} from "@/dal/settings";
import { getSealingObstacle, sealStoredValues, settleDecidedRequests } from "@/dal/stored-rows";
import { getTraceWithSpans } from "@/dal/traces";
import { db } from "@/db";
import { guardrailPolicies, hitlCheckpoints, spans, traces } from "@/db/schema";
import { apiRequest, approvalBody, cleanUp, createApiKey, createWorkspace } from "./helpers";

const PATH = "/api/v1/hitl/checkpoints";
const OWN = "integration-own-signing-key";
const callback = { callbackUrl: "https://1.1.1.1/hook" };

async function request(key: string, extra: Record<string, unknown>) {
  const response = await createApproval(apiRequest(PATH, { key, body: approvalBody(extra) }));
  expect(response.status).toBe(201);
  return (await response.json()) as { checkpointId: string; traceId: string };
}
/** Decides the request and returns the value its message was signed with. */
async function signedWith(ctx: Awaited<ReturnType<typeof createWorkspace>>, checkpointId: string) {
  await decideHitlCheckpoint(ctx, { checkpointId, expectedVersion: 1, decision: "approve" });
  const send = vi.fn<WebhookSender>(async () => ({ result: "delivered" }));
  await sendDueMessages({ checkpointId, send });
  return send.mock.calls[0]?.[0].signingSecret;
}
const requestRow = async (id: string) =>
  (await db.select().from(hitlCheckpoints).where(eq(hitlCheckpoints.id, id)))[0]!;
const policyRow = async (orgId: string) =>
  (await db.select().from(guardrailPolicies).where(eq(guardrailPolicies.orgId, orgId)))[0]!;

beforeAll(async () => { await migrate(db, { migrationsFolder: "./drizzle" }); });
afterAll(cleanUp);

describe("stored signing values", () => {
  it("are saved sealed, still sign, and never come back from a read", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const own = await request(key, { ...callback, callbackSecret: OWN });
    const shared = await request(key, callback);
    const workspaceSecret = await rotateTenantWebhookSigningSecret(ctx);
    expect(workspaceSecret).toMatch(/^whsec_/);

    expect((await requestRow(own.checkpointId)).callbackSecret).toMatch(/^sealed\.v1\./);
    expect((await policyRow(ctx.orgId)).webhookSigningSecret).toMatch(/^sealed\.v1\./);
    expect(await signedWith(ctx, own.checkpointId)).toBe(OWN);
    expect(await signedWith(ctx, shared.checkpointId)).toBe(workspaceSecret);

    const api = await readApproval(apiRequest(`${PATH}/${own.checkpointId}`, { key }), { params: Promise.resolve({ id: own.checkpointId }) });
    const settings = await listOrgMembersAndKeys(ctx);
    expect(settings.webhookSecretStatus).toBe("set");
    const everything = JSON.stringify([await api.json(), settings, await listHitlCheckpoints(ctx), await getTraceWithSpans(ctx, own.traceId)]);
    for (const secret of [OWN, workspaceSecret, "sealed.v1."]) expect(everything).not.toContain(secret);
  });

  it("do not sign for another workspace or request", async () => {
    const ctx = await createWorkspace();
    const other = await createWorkspace();
    const key = await createApiKey(ctx);
    const first = await request(key, { ...callback, callbackSecret: OWN });
    const second = await request(key, { ...callback, callbackSecret: "another-signing-key-value" });
    await db.update(hitlCheckpoints).set({ callbackSecret: (await requestRow(first.checkpointId)).callbackSecret })
      .where(eq(hitlCheckpoints.id, second.checkpointId));
    expect(await signedWith(ctx, second.checkpointId)).toBeUndefined();

    await rotateTenantWebhookSigningSecret(ctx);
    await db.update(guardrailPolicies).set({ webhookSigningSecret: (await policyRow(ctx.orgId)).webhookSigningSecret })
      .where(eq(guardrailPolicies.orgId, other.orgId));
    await expect(ensureTenantWebhookSigningSecret(other)).rejects.toThrow("does not belong to this row");
  });

  it("from older rows still sign, before and after the backfill", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const requests = [await request(key, callback), await request(key, callback)];
    for (const { checkpointId } of requests) {
      await db.update(hitlCheckpoints).set({ callbackSecret: OWN }).where(eq(hitlCheckpoints.id, checkpointId));
    }
    await db.update(guardrailPolicies).set({ webhookSigningSecret: "whsec_older_row" }).where(eq(guardrailPolicies.orgId, ctx.orgId));
    expect(await signedWith(ctx, requests[0]!.checkpointId)).toBe(OWN);
    expect(await ensureTenantWebhookSigningSecret(ctx)).toBe("whsec_older_row");

    const dryRun = await sealStoredValues({ apply: false });
    expect(dryRun.requests.sealed).toBeGreaterThanOrEqual(2);
    expect((await requestRow(requests[1]!.checkpointId)).callbackSecret).toBe(OWN);

    await sealStoredValues({ apply: true });
    expect((await requestRow(requests[1]!.checkpointId)).callbackSecret).toMatch(/^sealed\.v1\./);
    expect((await policyRow(ctx.orgId)).webhookSigningSecret).toMatch(/^sealed\.v1\./);
    vi.stubEnv("SECRET_ENCRYPTION_STRICT", "true");
    expect(await signedWith(ctx, requests[1]!.checkpointId)).toBe(OWN);
    expect(await ensureTenantWebhookSigningSecret(ctx)).toBe("whsec_older_row");
    vi.unstubAllEnvs();
    expect((await sealStoredValues({ apply: true })).requests.sealed).toBe(0);
  });
});

describe("the backfill's key check", () => {
  const none = { sealed: 0, unreadable: 0, confirmed: 0 };

  it("notices another key under the same version", async () => {
    const ctx = await createWorkspace();
    await request(await createApiKey(ctx), { ...callback, callbackSecret: OWN });
    const before = await sealStoredValues({ apply: false });
    expect(before.requests.confirmed).toBeGreaterThanOrEqual(1);
    const version = process.env.SECRET_ENCRYPTION_KEYS!.split(":")[0];
    vi.stubEnv("SECRET_ENCRYPTION_KEYS", `${version}:${Buffer.alloc(32, 7).toString("base64")}`);
    const wrong = await sealStoredValues({ apply: false });
    vi.unstubAllEnvs();
    expect(wrong.requests.unreadable).toBeGreaterThanOrEqual(1);
    expect(getSealingObstacle(wrong)).toContain("do not open with these keys");
  });

  it("writes only when a value sealed by the app shows that the key is the same", () => {
    expect(getSealingObstacle({ workspaces: { ...none, sealed: 3 }, requests: none })).toContain("cannot be compared");
    expect(getSealingObstacle({ workspaces: { ...none, sealed: 3 }, requests: { ...none, confirmed: 1 } })).toBeNull();
    expect(getSealingObstacle({ workspaces: none, requests: none })).toBeNull();
  });
});

describe("request traces from before decisions closed them", () => {
  it("are closed by the backfill, and open requests stay open", async () => {
    const ctx = await createWorkspace();
    const key = await createApiKey(ctx);
    const decided = await request(key, {});
    const open = await request(key, {});
    await db.update(hitlCheckpoints).set({ state: "REJECTED" }).where(eq(hitlCheckpoints.id, decided.checkpointId));
    expect(await settleDecidedRequests({ apply: false })).toBeGreaterThanOrEqual(1);
    await settleDecidedRequests({ apply: true });
    const status = async (traceId: string) => [
      (await db.select().from(traces).where(eq(traces.id, traceId)))[0]!.status,
      (await db.select().from(spans).where(eq(spans.traceId, traceId)))[0]!.status,
    ];
    expect(await status(decided.traceId)).toEqual(["blocked", "blocked"]);
    expect(await status(open.traceId)).toEqual(["pending_approval", "pending_approval"]);
  });
});
