import { expect, test } from "@playwright/test";

test.describe("Spanrail Cloud E2E release gate", () => {
  test("1. Health check & zero-auth isolated sandbox boot with 10k ledger, URL filter persistence & waterfall", async ({
    page,
    request,
  }) => {
    const health = await request.get("/api/health");
    expect(health.status()).toBe(200);
    const healthJson = (await health.json()) as { status: string; db: string; fixtureRows: number };
    expect(healthJson.status).toBe("ok");
    expect(healthJson.db).toBe("connected");
    expect(healthJson.fixtureRows).toBeGreaterThanOrEqual(10_000);

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Agent traces" })).toBeVisible();
    await expect(page.getByText(/Showing \d+ of 10,00\d traces/i)).toBeVisible();

    await page.getByRole("button", { name: "Blocked", exact: true }).click();
    await expect(page).toHaveURL(/status=blocked/);
    await page.reload();
    await expect(page).toHaveURL(/status=blocked/);
    await expect(page.getByRole("button", { name: "Blocked", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    await page.getByRole("button", { name: "All", exact: true }).click();
    const scrollContainer = page.getByRole("region", { name: "Virtualized traces ledger" });
    await scrollContainer.evaluate((el) => {
      el.scrollTop = 2800;
    });

    await page.getByRole("button", { name: /tr_/i }).first().click();
    await expect(page).toHaveURL(/trace=/);
    await expect(page.getByText(/Execution waterfall/i)).toBeVisible();
  });

  test("2. Live HITL agent pause -> edit JSON payload & approve -> persists across hard reload", async ({
    page,
  }) => {
    await page.goto("/hitl");
    await expect(page.getByRole("heading", { name: "HITL approval queue" })).toBeVisible();

    await page.getByRole("button", { name: /issue_refund/i }).first().click();
    await expect(page.getByRole("heading", { name: "issue_refund" })).toBeVisible();

    await page.getByRole("button", { name: /Edit payload/i }).click();
    const editor = page.getByRole("textbox", { name: "Edited JSON tool payload" });
    await expect(editor).toBeVisible();

    const currentJson = await editor.inputValue();
    const parsed = JSON.parse(currentJson) as Record<string, unknown>;
    parsed.amount_cents = 45_000;
    await editor.fill(JSON.stringify(parsed, null, 2));

    await page.getByRole("button", { name: /Commit edit & resume/i }).click();
    await expect(page.getByText(/Resumed execution output/i)).toBeVisible();

    await page.reload();
    await page.getByRole("button", { name: /History/i }).click();
    await page.getByRole("button", { name: /issue_refund/i }).first().click();
    await expect(page.getByText(/Resumed execution output/i)).toBeVisible();
    await expect(page.getByText("45000", { exact: true })).toBeVisible();
  });

  test("3. Simulated server failure toggle rolls back optimistic trace star with visible alert", async ({
    page,
  }) => {
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: /Settings & guardrails/i })).toBeVisible();

    const simSwitch = page.getByRole("switch", { name: "Simulated server failure mode" });
    await simSwitch.click();
    await expect(page.getByText(/Simulated server failure enabled/i)).toBeVisible();

    await page.goto("/");
    const starBtn = page.getByRole("button", { name: /Star trace|Unstar trace/i }).first();
    const initialPressed = await starBtn.getAttribute("aria-pressed");
    await starBtn.click();

    await expect(page.getByText(/Trace update rolled back/i)).toBeVisible();
    await expect(starBtn).toHaveAttribute("aria-pressed", initialPressed ?? "false");

    await page.goto("/settings");
    await page.getByRole("switch", { name: "Simulated server failure mode" }).click();
    await expect(page.getByText(/Simulated server failure disabled/i)).toBeVisible();
  });

  test("4. Cross-sandbox IDOR rejection & invalid API key 401 defense", async ({ browser }) => {
    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage();
    await pageA.goto("/");

    const ingestRes = await ctxA.request.post("/api/v1/traces", {
      data: {
        traces: [
          {
            serviceName: "refund-agent",
            environment: "sandbox",
            model: "gemini-3.8-flash",
            provider: "google",
            status: "ok",
            latencyMs: 215,
            tokensIn: 300,
            tokensOut: 90,
          },
        ],
      },
    });
    expect(ingestRes.status()).toBe(201);
    const { traceIds } = (await ingestRes.json()) as { traceIds: string[] };
    const privateTraceId = traceIds[0]!;
    expect(privateTraceId).toBeTruthy();

    const ctxB = await browser.newContext();
    const pageB = await ctxB.newPage();
    await pageB.goto("/");

    const idorRead = await ctxB.request.get(`/api/v1/traces/${privateTraceId}/spans`);
    expect(idorRead.status()).toBe(404);

    const badKeyRes = await ctxB.request.post("/api/v1/traces", {
      headers: { Authorization: "Bearer sr_live_forged_invalid_token_12345" },
      data: {
        traces: [
          {
            serviceName: "refund-agent",
            model: "gemini-3.8-flash",
            provider: "google",
            status: "ok",
            latencyMs: 100,
          },
        ],
      },
    });
    expect(badKeyRes.status()).toBe(401);

    await ctxA.close();
    await ctxB.close();
  });

  test("5. Billing duplicate webhook idempotency test persists deduplicated audit proof", async ({
    page,
  }) => {
    await page.goto("/billing");
    await expect(page.getByRole("heading", { name: "Metered billing" })).toBeVisible();

    await page.getByRole("button", { name: /Replay duplicate webhook/i }).click();
    await expect(page.getByText("#1: processed", { exact: true })).toBeVisible();
    await expect(page.getByText("#2: deduplicated", { exact: true })).toBeVisible();
    await expect(page.getByText("Duplicate quota delta: 0", { exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByText(/evt_idempotency_demo_/i).first()).toBeVisible();
  });

  test("6. Phone viewport (390x844 OnePlus 12R profile) has 0px horizontal overflow & 44px+ bottom dock", async ({
    browser,
  }) => {
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await mobileCtx.newPage();

    for (const route of ["/", "/hitl", "/evals", "/sdk", "/billing", "/settings"]) {
      await page.goto(route);
      await page.waitForLoadState("networkidle");

      const overflowPx = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      expect(overflowPx, `Horizontal overflow detected on ${route}`).toBeLessThanOrEqual(0);
    }

    const mobileNav = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(mobileNav).toBeVisible();
    const firstLinkBox = await mobileNav.getByRole("link").first().boundingBox();
    expect(firstLinkBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    await mobileCtx.close();
  });
});