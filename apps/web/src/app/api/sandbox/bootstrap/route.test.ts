import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/dal/sandbox", () => ({
  SANDBOX_COOKIE_NAME: "sandbox",
  SANDBOX_TTL_SECONDS: 60,
  SandboxRateLimitError: class extends Error {
    constructor(readonly resetAt: Date) { super("limited"); }
  },
  bootstrapSandboxForIp: vi.fn(),
  findActiveSandboxByCookie: vi.fn(async () => null),
  sweepExpiredSandboxes: vi.fn(),
}));
import { bootstrapSandboxForIp, SandboxRateLimitError } from "@/dal/sandbox";
import { GET } from "./route";

const open = (headers: Record<string, string>) =>
  GET(new NextRequest("http://localhost:3000/api/sandbox/bootstrap?next=%2Fhitl", { headers: { host: "localhost:3000", ...headers } }));

describe("starting a demo that is not available", () => {
  const resetAt = new Date(Date.now() + 25 * 60_000);
  beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

  it("sends a browser over the limit to a page that knows the wait and the way back", async () => {
    vi.mocked(bootstrapSandboxForIp).mockRejectedValue(new SandboxRateLimitError(resetAt));
    for (const headers of [{ "sec-fetch-dest": "document" }, { accept: "text/html,*/*" }] as Record<string, string>[]) {
      const response = await open(headers);
      expect(response.status).toBe(303);
      const target = new URL(response.headers.get("location")!);
      expect(target.origin + target.pathname).toBe("http://localhost:3000/demo-busy");
      expect(target.searchParams.get("until")).toBe(String(Math.ceil(resetAt.getTime() / 1000)));
      expect(target.searchParams.get("next")).toBe("/hitl");
    }
  });

  it("answers a script with JSON and a Retry-After header", async () => {
    vi.mocked(bootstrapSandboxForIp).mockRejectedValue(new SandboxRateLimitError(resetAt));
    const response = await open({ accept: "application/json" });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(1400);
    expect(await response.json()).toMatchObject({ code: "SANDBOX_RATE_LIMITED" });
  });

  it("sends a browser to the same page when the demo cannot be made", async () => {
    vi.mocked(bootstrapSandboxForIp).mockRejectedValue(new Error("database down"));
    const response = await open({ "sec-fetch-dest": "document" });
    expect(response.headers.get("location")).toContain("/demo-busy?reason=error");
    expect((await open({ accept: "application/json" })).status).toBe(500);
  });
});
