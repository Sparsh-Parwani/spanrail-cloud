import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { proxy } from "./proxy";

const visit = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  proxy(new NextRequest(`http://localhost:3000${path}`, { method, headers: { "sec-fetch-dest": "document", "user-agent": "Mozilla/5.0 Firefox/150.0", ...headers } }));

describe("a first visit", () => {
  it("goes straight to the demo setup and keeps the address", () => {
    const response = visit("/hitl?state=open&q=a%26b");
    const target = new URL(response.headers.get("location")!);
    expect(response.status).toBe(307);
    expect(target.origin + target.pathname).toBe("http://localhost:3000/api/sandbox/bootstrap");
    expect(target.searchParams.get("next")).toBe("/hitl?state=open&q=a%26b");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
  });

  it.each([
    ["a visitor with a demo", "/", { cookie: "sr_sandbox=abc.def" }],
    ["someone signed in", "/", { cookie: "better-auth.session_token=abc" }],
    ["someone signed in over https", "/", { cookie: "__Secure-better-auth.session_token=abc" }],
    ["a search crawler", "/", { "user-agent": "Googlebot/2.1" }],
    ["a page that loads data", "/", { "sec-fetch-dest": "empty", accept: "*/*" }],
    ["a page opened ahead of time", "/", { "sec-purpose": "prefetch;prerender" }],
    ["the sign-in page", "/sign-in", {}],
    ["the busy page", "/demo-busy", {}],
    ["the API", "/api/v1/traces", {}],
  ] as [string, string, Record<string, string>][])("lets %s through", (_, path, headers) => {
    expect(visit(path, headers).headers.get("location")).toBeNull();
  });

  it("lets a form through", () => {
    expect(visit("/", {}, "POST").headers.get("location")).toBeNull();
  });
});
