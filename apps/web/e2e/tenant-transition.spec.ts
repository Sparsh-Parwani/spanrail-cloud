import crypto from "node:crypto";
import { expect, test } from "@playwright/test";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { createDirectDb } from "../src/db/client";
import { account, member, organization, orgBillingMeters, traces, user } from "../src/db/schema";

const password = ["isolated", "test", "password", "only"].join("-");
const suffix = crypto.randomUUID();
const users = ["alpha", "beta"].map((name) => ({ id: `browser_${name}_${suffix}`, email: `${name}.${suffix}@example.test`, trace: `private_${name}_${suffix}` }));
let database: ReturnType<typeof createDirectDb>;

test.beforeAll(async () => {
  database = createDirectDb();
  for (const fixture of users) {
    await database.db.insert(user).values({ id: fixture.id, name: "Sparsh Parwani", email: fixture.email });
    await database.db.insert(account).values({ id: fixture.id, userId: fixture.id, accountId: fixture.id, providerId: "credential", password: await hashPassword(password) });
    await database.db.insert(organization).values({ id: fixture.id, name: fixture.id, slug: fixture.id });
    await database.db.insert(member).values({ id: fixture.id, userId: fixture.id, organizationId: fixture.id, role: "owner" });
    await database.db.insert(traces).values({ orgId: fixture.id, externalTraceId: fixture.trace, serviceName: "test-private", model: "test", provider: "custom", status: "ok", latencyMs: 1, startedAt: new Date() });
  }
});
test.afterAll(async () => {
  for (const fixture of users) {
    await database.db.delete(organization).where(eq(organization.id, fixture.id));
    await database.db.delete(user).where(eq(user.id, fixture.id));
  }
  await database.pool.end();
});

test("one browser separates org A, sandbox and org B caches and enforces checkpoint quotas", async ({ page, context }) => {
  await context.setExtraHTTPHeaders({ "x-forwarded-for": `198.19.${crypto.randomInt(0, 255)}.${crypto.randomInt(1, 255)}` });
  await page.goto("/sign-in");
  const signIn = async (fixture: typeof users[number]) => {
    await page.getByLabel("Email", { exact: true }).fill(fixture.email);
    await page.getByLabel("Password (min 10 chars)").fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Agent traces" })).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(`Inspect trace ${fixture.trace}`) })).toBeVisible();
  };
  await signIn(users[0]!);
  await page.getByRole("link", { name: "Settings", exact: true }).first().click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Agent traces" })).toBeVisible();
  await expect(page.getByText(users[0]!.trace, { exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Sign in for orgs & API keys" }).click();
  await signIn(users[1]!);
  await expect(page.getByText(users[0]!.trace, { exact: true })).toHaveCount(0);

  await database.db.update(orgBillingMeters).set({ tracesUsedPeriod: 10000, monthlyTraceLimit: 10000 }).where(eq(orgBillingMeters.orgId, users[1]!.id));
  const checkpoint = await page.request.post("/api/v1/hitl/checkpoints", { data: { agentName: "test", toolName: "refund", riskReason: "quota regression", proposedPayload: {} } });
  expect(checkpoint.status()).toBe(402);
  const ingestion = await page.request.post("/api/v1/traces", { data: { serviceName: "test", model: "test", provider: "custom", latencyMs: 1 } });
  expect(ingestion.status()).toBe(402);
});
