import { expect, test } from "@playwright/test";
import crypto from "node:crypto";

const testHeaders = () => ({ "x-forwarded-for": `198.18.${crypto.randomInt(0, 256)}.${crypto.randomInt(1, 255)}` });
test.beforeEach(async ({ context }) => { await context.setExtraHTTPHeaders(testHeaders()); });

test("fresh bootstrap preserves a filtered deep link", async ({ page }) => {
  await page.goto("/?status=blocked&q=refund");
  await expect(page).toHaveURL(/status=blocked/);
  await expect(page.getByRole("searchbox")).toHaveValue("refund");
});

test("focused navigation keeps native Enter and reset does not restore search", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("link", { name: /^HITL queue/ }).first();
  await nav.focus(); await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/hitl/);
  await page.goto("/");
  const search = page.getByRole("searchbox");
  await search.fill("doc-triage");
  await expect(page).toHaveURL(/q=doc-triage/);
  await page.keyboard.press("Control+k");
  await page.getByText("Reset trace filters", { exact: true }).click();
  await expect(page).not.toHaveURL(/q=/);
  await expect(search).toHaveValue("");
});

test("dropped policy transport refreshes saved state without an unhandled error", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/settings");
  const policy = page.getByRole("switch", { name: /PII/i }).last();
  const original = await policy.getAttribute("aria-checked");
  await page.route("**/settings", async (route) => {
    if (route.request().method() === "POST") await route.abort("failed"); else await route.continue();
  });
  await policy.click();
  await expect(page.getByText(/write outcome is unknown/i)).toBeVisible();
  await expect(policy).toHaveAttribute("aria-checked", original!);
  expect(errors).toEqual([]);
});

for (const width of [1024, 1100, 1280, 1440]) {
  test(`ledger columns remain reachable at ${width}px and inspector has protected focus`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    const ledger = page.getByRole("list", { name: "Virtualized traces ledger" });
    await expect(ledger).toBeVisible();
    const scroll = ledger.locator("..").locator("..");
    await scroll.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
    const star = ledger.getByRole("button", { name: /Star trace|Unstar trace/ }).first();
    const box = await star.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await ledger.getByRole("button", { name: /Inspect trace/ }).first().click();
    await expect(page.getByRole("dialog", { name: /Trace waterfall inspector/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).not.toBeVisible();
  });
}

test("HITL hard navigation hydrates and phone controls honor the touch floor", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce", extraHTTPHeaders: testHeaders() });
  const page = await context.newPage(); const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (entry) => { if (entry.type() === "error" && /hydration|#418/i.test(entry.text())) errors.push(entry.text()); });
  for (const route of ["/hitl", "/", "/evals", "/sdk", "/settings"]) {
    await page.goto(route);
    await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeVisible();
    const small = await page.locator("button:visible,a[href]:visible").evaluateAll((elements) => elements.filter((element) => {
      if (element.closest("nextjs-portal") || (element.getRootNode() instanceof ShadowRoot && (element.getRootNode() as ShadowRoot).host.tagName.toLowerCase() === "nextjs-portal")) return false;
      const rect = element.getBoundingClientRect();
      return rect.height > 0 && (rect.height < 44 || rect.width < 44);
    }).map((element) => ({label: element.getAttribute("aria-label") ?? element.textContent?.trim(), width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height})).slice(0, 10));
    expect(small, route).toEqual([]);
  }
  expect(errors).toEqual([]);
  await context.close();
});

for (const width of [1440, 390]) {
test(`directed simulated refund preserves its trace and creates an identifiable regression case at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.goto("/");
  await page.getByText("Engineering behind the demo", { exact: true }).click();
  const story = page.getByRole("region", { name: "Guided refund demo" });
  await expect(story).toBeVisible();
  expect(await page.getByRole("list", { name: "Virtualized traces ledger" }).evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(100);
  await page.screenshot({ path: `../../docs/media/remediation-2026-12-16/${width}-entry.png` });
  await page.getByText("Engineering behind the demo", { exact: true }).click();
  await page.getByRole("link", { name: "Review this refund" }).click();
  await expect(page).toHaveURL(/checkpoint=/);
  await page.getByRole("button", { name: /Edit payload/ }).click();
  const editor = page.getByRole("textbox", { name: "Edited JSON tool payload" });
  const draft = JSON.parse(await editor.inputValue()); draft.amount_cents = 45000;
  await editor.fill(JSON.stringify(draft, null, 2));
  await page.screenshot({ path: `../../docs/media/remediation-2026-12-16/${width}-edit.png` });
  await editor.press("Alt+a");
  await expect(editor).toHaveValue(JSON.stringify(draft, null, 2));
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /Approve edit & simulate outcome/ }).click();
  await expect(page.getByText("Demo simulation outcome", { exact: true }).filter({ visible: true })).toBeVisible();
  await page.screenshot({ path: `../../docs/media/remediation-2026-12-16/${width}-outcome.png` });
  await page.getByRole("link", { name: "Follow this outcome to its trace" }).click();
  await expect(page).toHaveURL(/trace=/);
  await expect(page.getByText("Demo simulation · no external execution", { exact: true })).toBeVisible();
  await page.screenshot({ path: `../../docs/media/remediation-2026-12-16/${width}-trace.png` });
  await page.getByRole("button", { name: "Add to evals" }).click();
  await expect(page).toHaveURL(/\/evals\?case=/);
  const caseId = new URL(page.url()).searchParams.get("case")!;
  await expect(page.locator('li[aria-current="true"]').filter({ hasText: /./ }).first()).toBeVisible();
  await page.getByRole("button", { name: /Run .*case eval suite/ }).click();
  await expect(page.getByText(/Demo simulation.*outputs/i)).toBeVisible();
  await expect(page.getByText("Streaming assertions…")).toHaveCount(0);
  await expect(page.locator('li[aria-current="true"]').filter({ hasText: /v15/ })).toBeVisible();
  await page.locator('li[aria-current="true"]').filter({ hasText: /v15/ }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `../../docs/media/remediation-2026-12-16/${width}-evaluation.png`, fullPage: true });
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`case=${caseId}`));
  await expect(page.getByText(/Demo simulation.*outputs/i)).toBeVisible();
});
}

test("trace HTTP failure is recoverable and does not pretend the dataset is empty", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Agent traces" })).toBeVisible();
  await page.route("**/api/v1/traces?**", (route) => route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"test unavailable"}' }));
  await page.evaluate(() => window.history.pushState(null, "", "/?q=isolated-unmatched-retry"));
  await expect(page.getByRole("alert").filter({ hasText: "Traces could not be loaded" })).toBeVisible();
  await expect(page.getByText("No traces match")).toHaveCount(0);
  await page.unroute("**/api/v1/traces?**");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText(/No traces match/)).toBeVisible();
});

test("Back and Forward synchronize search without resubmitting a stale draft", async ({ page }) => {
  await page.goto("/?q=refund");
  await expect(page.getByRole("searchbox")).toHaveValue("refund");
  await page.evaluate(() => window.history.pushState(null, "", "/?q=doc-triage"));
  await expect(page.getByRole("searchbox")).toHaveValue("doc-triage");
  await page.goBack();
  await expect(page.getByRole("searchbox")).toHaveValue("refund");
  await page.goForward();
  await expect(page.getByRole("searchbox")).toHaveValue("doc-triage");
});

test("approval shortcuts follow URL selection and stay within the inbox", async ({ page }) => {
  await page.goto("/hitl");
  const choices = page.getByRole("region", { name: "Approval inbox" }).getByRole("list").getByRole("button");
  await choices.nth(0).click();
  await expect(choices.nth(0)).toHaveAttribute("aria-pressed", "true");
  const firstUrl = page.url();
  await choices.nth(0).press("j");
  await expect(choices.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(page).not.toHaveURL(firstUrl);
  const nextUrl = page.url();
  await page.getByRole("button", { name: /^Run HITL agent/ }).first().focus();
  await page.keyboard.press("k");
  await expect(page).toHaveURL(nextUrl);
});

test("an interrupted evaluation preserves partial evidence and cannot appear completed", async ({ page }) => {
  await page.goto("/evals");
  await page.route("**/api/evals/run", (route) => route.fulfill({ status: 200, contentType: "application/x-ndjson", body: JSON.stringify({ type: "run_started", mode: "deterministic_replay", casesTotal: 6 }) + "\n" }));
  await page.getByRole("button", { name: /Run .*case eval suite/ }).click();
  await expect(page.getByRole("alert").filter({ hasText: "stream ended before completion" })).toBeVisible();
  await expect(page.getByText(/Demo simulation.*outputs/i)).toBeVisible();
  await page.getByRole("button", { name: "Provider Fails if unavailable" }).click();
  await expect(page.getByText(/Demo simulation.*outputs/i)).toBeVisible();
});

test("production CSP gives every script the response nonce and hydrates without violations", async ({ page }) => {
  test.skip(process.env.SPANRAIL_TEST_SERVER_MODE !== "production", "Requires the guarded production test server.");
  await page.addInitScript(() => {
    (window as unknown as { cspViolations: string[] }).cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => (window as unknown as { cspViolations: string[] }).cspViolations.push(event.violatedDirective));
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Complete the cookie redirect before measuring a particular document's nonce.
  await page.request.get("/api/sandbox/bootstrap?next=%2F");
  const response = await page.goto("/");
  await expect(page.getByRole("heading", { name: "Agent traces" })).toBeVisible();
  const csp = response!.headers()["content-security-policy"]!;
  expect(csp).not.toContain("unsafe-inline' 'unsafe-eval");
  expect(csp).not.toContain("unsafe-eval");
  const nonce = /'nonce-([^']+)'/.exec(csp)![1];
  const scriptNonces = await page.locator("script").evaluateAll((scripts) => (scripts as HTMLScriptElement[]).filter((script) => script.type !== "application/ld+json").map((script) => script.nonce));
  expect(scriptNonces.length).toBeGreaterThan(0);
  expect(scriptNonces.every((value) => value === nonce)).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations)).toEqual([]);
  expect(errors).toEqual([]);
  const next = await page.request.get("/");
  expect(next.headers()["content-security-policy"]).not.toBe(csp);
  console.log("Production startup lab sample", await page.evaluate(() => ({ navigation: performance.getEntriesByType("navigation").map((entry) => ({ ttfbMs: (entry as PerformanceNavigationTiming).responseStart, domContentLoadedMs: (entry as PerformanceNavigationTiming).domContentLoadedEventEnd })) })));
});

for (const width of [1440, 390]) {
  test(`navigation keeps the workspace visible while waiting at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/sdk");
    const navigation = page.getByRole("navigation", { name: width === 390 ? "Mobile navigation" : "Primary sections" });
    await expect(navigation).toBeVisible();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/hitl?*", async (route) => {
      await held;
      await route.continue();
    });
    const request = page.waitForRequest((req) => new URL(req.url()).pathname === "/hitl");
    await navigation.getByRole("link", { name: /HITL/ }).click();
    await request;
    try {
      // Allow the router to reveal any prefetched fallback while the response is held.
      await page.waitForTimeout(750);
      await expect(navigation).toBeVisible();
      await expect(page.getByText("Loading your workspace…", { exact: true })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath("pending-navigation.png") });
    } finally { release(); }
    await expect(page).toHaveURL(/\/hitl/);
    await expect(navigation.getByRole("link", { name: /HITL/ })).toHaveAttribute("aria-current", "page");
    expect(errors).toEqual([]);
  });
}
