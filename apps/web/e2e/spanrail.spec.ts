import { expect, test } from "@playwright/test";
import crypto from "node:crypto";

const testHeaders = () => ({ "x-forwarded-for": `198.18.${crypto.randomInt(0, 256)}.${crypto.randomInt(1, 255)}` });
test.beforeEach(async ({ context }) => { await context.setExtraHTTPHeaders(testHeaders()); });

test.describe("Spanrail Cloud E2E release gate", () => {
  test("1. Health check, zero-auth sandbox boot, ledger, URL filter persistence, bad query resilience & waterfall", async ({
    page,
    request,
  }) => {
    const health = await request.get("/api/health");
    expect(health.status()).toBe(200);
    const healthJson = (await health.json()) as { status: string; db: string; fixtureRows: number };
    expect(healthJson.status).toBe("ok");
    expect(healthJson.db).toBe("connected");
    expect(healthJson.fixtureRows).toBeGreaterThanOrEqual(0);

    // Malformed query param must never 500-crash /
    const badRouteRes = await page.goto("/?status=invalid_bogus");
    expect(badRouteRes?.status()).toBeLessThan(500);
    await expect(page.getByRole("heading", { name: "Agent traces" })).toBeVisible();

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Agent traces" })).toBeVisible();

    // Malformed pagination cursor on API must cleanly return 400 (never 500)
    const badCursorRes = await page.request.get("/api/v1/traces?cursor=not_valid_base64");
    expect(badCursorRes.status()).toBe(400);

    await page.getByRole("button", { name: "Blocked", exact: true }).click();
    await expect(page).toHaveURL(/status=blocked/);
    await page.reload();
    await expect(page).toHaveURL(/status=blocked/);
    await expect(page.getByRole("button", { name: "Blocked", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    await page.getByRole("button", { name: "All", exact: true }).click();
    const scrollContainer = page.getByRole("list", { name: "Virtualized traces ledger" });
    await expect(scrollContainer).toBeVisible();

    await page.getByRole("button", { name: /tr_/i }).first().click();
    await expect(page).toHaveURL(/trace=/);
    await expect(page.getByText(/Execution waterfall/i)).toBeVisible();
  });

  test("2. Simulated HITL agent pause -> edit JSON payload & approve -> persists across hard reload", async ({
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

    await page.getByRole("button", { name: /Approve edit & simulate outcome/i }).click();
    await expect(page.getByText(/Demo simulation outcome/i)).toBeVisible();

    await page.reload();
    await page.getByRole("button", { name: /History/i }).click();
    await page.getByRole("button", { name: /issue_refund/i }).first().click();
    await expect(page.getByText(/Demo simulation outcome/i)).toBeVisible();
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

  test("4. Cross-sandbox IDOR, Idempotency-Key deduplication, OTLP GenAI ingest & external HITL SSRF block", async ({
    browser,
  }) => {
    const ctxA = await browser.newContext({ extraHTTPHeaders: testHeaders() });
    const pageA = await ctxA.newPage();
    await pageA.goto("/");
    await expect(pageA.getByRole("heading", { name: "Agent traces" })).toBeVisible();

    const idemKey = `e2e_idem_${Date.now()}`;
    const ingestPayload = {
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
    };

    const ingestRes = await ctxA.request.post("/api/v1/traces", {
      headers: { "Idempotency-Key": idemKey },
      data: ingestPayload,
    });
    expect(ingestRes.status()).toBe(201);
    const { traceIds } = (await ingestRes.json()) as { traceIds: string[] };
    const privateTraceId = traceIds[0]!;
    expect(privateTraceId).toBeTruthy();

    // Replay with identical Idempotency-Key -> deduplicated (200, insertedCount = 0)
    const replayRes = await ctxA.request.post("/api/v1/traces", {
      headers: { "Idempotency-Key": idemKey },
      data: ingestPayload,
    });
    expect(replayRes.status()).toBe(200);
    const replayJson = (await replayRes.json()) as { deduplicated: boolean; insertedCount: number };
    expect(replayJson.deduplicated).toBe(true);
    expect(replayJson.insertedCount).toBe(0);

    // OTLP/HTTP GenAI ingestion succeeds cleanly
    const otlpRes = await ctxA.request.post("/api/v1/otlp/v1/traces", {
      data: {
        resourceSpans: [
          {
            resource: { attributes: [{ key: "service.name", value: { stringValue: "otel-e2e" } }] },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: `e2eotlp${Date.now()}`,
                    spanId: "00f067aa0ba902b7",
                    name: "chat gemini-3.8-flash",
                    startTimeUnixNano: String(Date.now() * 1_000_000),
                    endTimeUnixNano: String((Date.now() + 240) * 1_000_000),
                    attributes: [
                      { key: "gen_ai.operation.name", value: { stringValue: "chat" } },
                      { key: "gen_ai.provider.name", value: { stringValue: "google" } },
                      { key: "gen_ai.request.model", value: { stringValue: "gemini-3.8-flash" } },
                      { key: "gen_ai.usage.input_tokens", value: { intValue: 400 } },
                      { key: "gen_ai.usage.output_tokens", value: { intValue: 120 } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(otlpRes.status()).toBe(200);

    // External HITL API rejects SSRF cloud-metadata callbackUrl with 400
    const ssrfRes = await ctxA.request.post("/api/v1/hitl/checkpoints", {
      data: {
        agentName: "refund-agent",
        toolName: "issue_refund",
        riskReason: "SSRF test",
        proposedPayload: { amount_cents: 60000 },
        callbackUrl: "https://169.254.169.254/latest/meta-data/",
      },
    });
    expect(ssrfRes.status()).toBe(400);

    // External HITL API also blocks bracketed IPv6 loopback SSRF callbackUrl with 400
    const ipv6SsrfRes = await ctxA.request.post("/api/v1/hitl/checkpoints", {
      data: {
        agentName: "refund-agent",
        toolName: "issue_refund",
        riskReason: "IPv6 SSRF test",
        proposedPayload: { amount_cents: 60000 },
        callbackUrl: "https://[::1]/hook",
      },
    });
    expect(ipv6SsrfRes.status()).toBe(400);

    // Separate sandbox context B cannot read A's private trace OR attach a HITL checkpoint to A's traceId (write IDOR 404)
    const ctxB = await browser.newContext({ extraHTTPHeaders: testHeaders() });
    const pageB = await ctxB.newPage();
    await pageB.goto("/");
    await expect(pageB.getByRole("heading", { name: "Agent traces" })).toBeVisible();

    const idorRead = await ctxB.request.get(`/api/v1/traces/${privateTraceId}/spans`);
    expect(idorRead.status()).toBe(404);

    const idorHitlWrite = await ctxB.request.post("/api/v1/hitl/checkpoints", {
      data: {
        traceId: privateTraceId,
        agentName: "refund-agent",
        toolName: "issue_refund",
        riskReason: "Cross-tenant traceId write IDOR attempt",
        proposedPayload: { amount_cents: 60000 },
      },
    });
    expect(idorHitlWrite.status()).toBe(404);

    // Forged Bearer sr_live_* token rejected with 401
    const badKeyRes = await ctxB.request.post("/api/v1/traces", {
      headers: { Authorization: "Bearer sr_live_forged_invalid_token_12345" },
      data: ingestPayload,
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
      extraHTTPHeaders: testHeaders(),
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await mobileCtx.newPage();

    for (const route of ["/", "/hitl", "/evals", "/sdk", "/billing", "/settings"]) {
      await page.goto(route);
      await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeVisible();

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
