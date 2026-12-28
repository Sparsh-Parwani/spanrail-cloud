import { expect, test, type Page } from "@playwright/test";
import crypto from "node:crypto";

const address = () => ({ "x-forwarded-for": `198.19.${crypto.randomInt(0, 256)}.${crypto.randomInt(1, 255)}` });
test.beforeEach(async ({ context }) => { await context.setExtraHTTPHeaders(address()); });

const shot = (name: string) => test.info().outputPath(`${name}.png`);
async function fitsWidth(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}
async function ask(page: Page, toolName: string, extra: Record<string, unknown> = {}) {
  const response = await page.request.post("/api/v1/hitl/checkpoints", {
    data: { agentName: "e2e-agent", toolName, riskReason: "Over the refund limit", proposedPayload: { amount_cents: 142_000 }, ...extra },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { checkpointId: string }).checkpointId;
}
async function report(page: Page, checkpointId: string, status: "ok" | "error") {
  const response = await page.request.post("/api/v1/traces", {
    data: { serviceName: "e2e-worker", model: "none", provider: "custom", latencyMs: 10, status, checkpointId },
  });
  expect(response.status()).toBe(201);
}

test("an SDK request goes from edit to the worker's result", async ({ page }) => {
  await page.goto("/hitl");
  const checkpointId = await ask(page, "e2e_refund", { estimatedImpactCents: 142_000 });
  const pane = page.getByRole("region", { name: "Checkpoint decision workbench" });
  await page.getByRole("button", { name: /e2e_refund/ }).first().click();
  await expect(pane.getByRole("heading", { name: "e2e_refund" })).toBeVisible();
  await expect(pane.getByText("Not given")).toBeVisible();
  await expect(pane.getByText("Policy cap")).toHaveCount(0);
  await expect(pane.getByText("$1,420.00", { exact: true })).toBeVisible();

  await pane.getByRole("button", { name: /Edit payload/ }).click();
  await pane.getByRole("textbox").first().fill(JSON.stringify({ amount_cents: 45_000 }));
  await expect(pane.getByText("$450.00", { exact: true })).toBeVisible();
  await expect(pane.getByText("Edited, was $1,420.00")).toBeVisible();
  await pane.getByRole("button", { name: /Approve edit/ }).click();
  await page.getByRole("button", { name: /^History/ }).click();
  await page.getByRole("button", { name: /e2e_refund/ }).first().click();
  await expect(pane.getByText("Edited · worker pending").first()).toBeVisible();
  await expect(pane.getByText("$450.00", { exact: true })).toBeVisible();
  await page.screenshot({ path: shot("worker-pending") });

  await report(page, checkpointId, "error");
  await expect(pane.getByText("Edited · worker failed").first()).toBeVisible();
  await expect(pane.getByText("The worker reported a failure.")).toBeVisible();
  await page.screenshot({ path: shot("worker-failed") });
  await report(page, checkpointId, "ok");
  await expect(pane.getByText("Edited · worker succeeded").first()).toBeVisible();
  await page.screenshot({ path: shot("worker-succeeded") });
  await pane.getByRole("link", { name: "Open the worker's trace" }).click();
  await expect(page.getByRole("dialog", { name: /Trace waterfall inspector/ })).toBeVisible();
  await expect(page.getByText("Confidence not given")).toBeVisible();
});

test("the worker's result reads well on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/hitl");
  const checkpointId = await ask(page, "e2e_phone");
  await page.getByRole("button", { name: /e2e_phone/ }).first().click();
  const sheet = page.getByRole("dialog", { name: "HITL checkpoint details" });
  await sheet.getByRole("button", { name: /^Approve/ }).first().click();
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/hitl/checkpoints/${checkpointId}`)).json()) as { state: string }).state).toBe("APPROVED");
  await report(page, checkpointId, "ok");
  await page.goto("/hitl");
  await page.getByRole("button", { name: /^History/ }).click();
  await page.getByRole("button", { name: /e2e_phone/ }).first().click();
  await expect(sheet.getByText("Approved · worker succeeded").first()).toBeVisible();
  const badge = (await sheet.getByText("Approved · worker succeeded").first().boundingBox())!;
  const link = (await sheet.getByRole("link", { name: "Inspect trace" }).boundingBox())!;
  expect(link.y + link.height <= badge.y || badge.x + badge.width <= link.x).toBe(true);
  await fitsWidth(page);
  await page.screenshot({ path: shot("phone") });
});

test("a new signing secret is shown once", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByText("No secret yet.")).toBeVisible();
  await page.getByRole("button", { name: "Create new secret" }).click();
  const field = page.getByLabel("New signing secret", { exact: true });
  await expect(field).toHaveValue(/^whsec_/);
  const secret = await field.inputValue();
  await page.screenshot({ path: shot("new-secret") });
  await page.reload();
  await expect(page.getByText("A secret is set.")).toBeVisible();
  expect(await page.content()).not.toContain(secret);
  expect(await page.content()).not.toContain("sealed.v1.");
  await page.screenshot({ path: shot("secret-set"), fullPage: true });
});

test("the eleventh new demo from one address gets a page", async ({ page }) => {
  for (let count = 0; count < 10; count += 1) {
    const response = await page.request.get("/api/sandbox/bootstrap", { maxRedirects: 0, headers: { cookie: "" } });
    expect(response.status()).toBe(307);
    await page.context().clearCookies();
  }
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/hitl");
    await expect(page).toHaveURL(/\/demo-busy\?/);
    await expect(page.getByRole("heading", { name: "Too many new demos from your network" })).toBeVisible();
    await expect(page.getByText(/Try again in \d+ minutes?, or sign in\./)).toBeVisible();
    const box = await page.getByRole("link", { name: "Try again" }).boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await fitsWidth(page);
    await page.screenshot({ path: shot(`demo-busy-${width}`) });
  }
});
