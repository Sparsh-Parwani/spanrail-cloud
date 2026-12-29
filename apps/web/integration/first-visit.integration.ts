import crypto from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";

vi.mock("server-only", () => ({}));

import { bootstrapSandboxForIp, findActiveSandboxByCookie } from "@/dal/sandbox";
import { db, getPool } from "@/db";
import { evalRuns, guardrailPolicies, hitlCheckpoints, rateLimitBuckets, sandboxTenants, spans, traces } from "@/db/schema";

const visitor = `test-${crypto.randomUUID()}`;
let sandboxId = "";

beforeAll(async () => { await migrate(db, { migrationsFolder: "./drizzle" }); });
afterAll(async () => {
  if (sandboxId) await db.delete(sandboxTenants).where(eq(sandboxTenants.id, sandboxId));
  await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.key, `sandbox_boot:${visitor}`));
  await getPool().end();
});

it("a new demo is complete after two trips to the database", async () => {
  const query = vi.spyOn(getPool(), "query"), connect = vi.spyOn(getPool(), "connect");
  const made = await bootstrapSandboxForIp(visitor);
  sandboxId = made.sandboxId;
  // One for the limit per address, one for the whole demo, and no transaction that adds more.
  expect(query).toHaveBeenCalledTimes(2);
  expect(connect.mock.calls.filter((args) => !args.length)).toEqual([]);
  query.mockRestore();
  connect.mockRestore();

  expect(await findActiveSandboxByCookie(made.cookieValue)).toMatchObject({ id: sandboxId, writeCount: 0 });
  expect(await db.select().from(guardrailPolicies).where(eq(guardrailPolicies.sandboxId, sandboxId))).toHaveLength(1);
  expect(await db.select().from(evalRuns).where(eq(evalRuns.sandboxId, sandboxId))).toHaveLength(2);
  expect(await db.select().from(traces).where(eq(traces.sandboxId, sandboxId))).toHaveLength(3);

  const steps = await db.select({ id: spans.id, name: spans.name, parent: spans.parentSpanId, trace: spans.traceId }).from(spans).innerJoin(traces, eq(spans.traceId, traces.id)).where(eq(traces.sandboxId, sandboxId));
  expect(steps).toHaveLength(7);
  for (const step of steps.filter((s) => s.parent)) expect(steps.find((s) => s.id === step.parent)?.trace).toBe(step.trace);

  const requests = await db.select().from(hitlCheckpoints).where(eq(hitlCheckpoints.sandboxId, sandboxId));
  expect(requests.map((r) => r.toolName).sort()).toEqual(["execute_sql_write", "issue_refund", "wire_payout"]);
  for (const tool of ["execute_sql_write", "issue_refund"]) {
    const request = requests.find((r) => r.toolName === tool)!;
    expect(steps.find((s) => s.id === request.spanId)).toMatchObject({ name: `hitl.gate:${tool}`, trace: request.traceId });
  }
  expect(new Set(requests.map((r) => r.changeSeq)).size).toBe(3);
});

it("a demo that cannot be written leaves nothing behind", async () => {
  const before = await db.$count(sandboxTenants);
  const random = vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000001");
  await expect(bootstrapSandboxForIp(visitor)).rejects.toThrow();
  random.mockRestore();
  expect(await db.select().from(sandboxTenants).where(eq(sandboxTenants.id, "00000000-0000-4000-8000-000000000001"))).toEqual([]);
  expect(await db.$count(sandboxTenants)).toBe(before);
});
