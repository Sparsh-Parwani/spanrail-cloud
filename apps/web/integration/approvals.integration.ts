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

import { POST as createApproval } from "@/app/api/v1/hitl/checkpoints/route";
import { db } from "@/db";
import { hitlCheckpoints, traces } from "@/db/schema";
import { promoteTraceToEvalCase } from "@/dal/eval-cases";
import { listHitlCheckpoints } from "@/dal/hitl";
import { getTraceWithSpans, ingestTraceBatch, queryTracesPage } from "@/dal/traces";
import { apiRequest, approvalBody, cleanUp, createApiKey, createWorkspace } from "./helpers";

const PATH = "/api/v1/hitl/checkpoints";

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
