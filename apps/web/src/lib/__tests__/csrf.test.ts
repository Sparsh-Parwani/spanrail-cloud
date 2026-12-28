import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { assertSameOriginRequest, CsrfError } from "@/lib/csrf";

const APP = "https://app.spanrail.test";
const request = (headers: Record<string, string>) =>
  new NextRequest(`${APP}/api/v1/traces`, { method: "POST", headers });
const check = (headers: Record<string, string>) => () => assertSameOriginRequest(request(headers));

describe("same-origin rule for requests signed in by cookie", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", APP);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", APP);
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("VERCEL_URL", "");
    vi.stubEnv("VERCEL_BRANCH_URL", "");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("accepts the app's own pages", () => {
    expect(check({ origin: APP, "sec-fetch-site": "same-origin" })).not.toThrow();
  });

  it("accepts a client that sends neither header, such as curl", () => {
    expect(check({})).not.toThrow();
  });

  it.each([
    ["another site", { origin: "https://evil.test" }],
    ["another site that the browser marks as cross-site", { origin: APP, "sec-fetch-site": "cross-site" }],
    ["a cross-site request without an Origin", { "sec-fetch-site": "cross-site" }],
    ["a look-alike host", { origin: "https://app.spanrail.test.evil.test" }],
    ["the right host over plain http", { origin: "http://app.spanrail.test" }],
    ["another port", { origin: "https://app.spanrail.test:8443" }],
    ["a sandboxed page, which sends the word null", { origin: "null" }],
    ["an Origin that is not a URL", { origin: "not a url" }],
  ])("refuses %s", (_name, headers) => {
    expect(check(headers as Record<string, string>)).toThrow(CsrfError);
  });

  it("answers 403 with a code a client can read", () => {
    try {
      assertSameOriginRequest(request({ origin: "https://evil.test" }));
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ status: 403, code: "CSRF_FORBIDDEN" });
    }
  });

  it("trusts the Host header on a local server but never on Vercel", () => {
    const headers = { origin: "https://other.test", host: "other.test" };
    expect(check(headers)).not.toThrow();
    vi.stubEnv("VERCEL", "1");
    expect(check(headers)).toThrow(CsrfError);
  });
});
