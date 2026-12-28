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
import { hitlCheckpoints } from "@/db/schema";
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
});
