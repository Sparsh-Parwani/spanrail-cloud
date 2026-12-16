import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("node:dns/promises", () => ({ default: { lookup: vi.fn() } }));
vi.mock("node:https", () => ({ default: { request: vi.fn() } }));
import dns from "node:dns/promises";
import https from "node:https";
import { postValidatedWebhook, validateSafeCallbackUrl } from "@/lib/webhook-delivery";

describe("webhook connection binding", () => {
  it("uses validated DNS for the socket while retaining hostname/TLS verification", async () => {
    vi.mocked(dns.lookup).mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }] as never);
    const target = await validateSafeCallbackUrl("https://customer.example/hook");
    expect(target.ok).toBe(true);
    if (!target.ok) throw new Error("Target unexpectedly rejected");
    let options: https.RequestOptions | undefined;
    vi.mocked(https.request).mockImplementationOnce(((_url: unknown, config: https.RequestOptions, response: (value: unknown) => void) => {
      options = config;
      response({ statusCode: 204, resume: vi.fn() });
      return { on: vi.fn(), end: vi.fn() };
    }) as never);
    expect(await postValidatedWebhook(target, "{}", { "Content-Type": "application/json" })).toBe(true);
    expect(https.request).toHaveBeenCalledWith("https://customer.example/hook", expect.objectContaining({ agent: false, family: 4 }), expect.any(Function));
    const resolved = vi.fn();
    options!.lookup!("customer.example", {}, resolved);
    expect(resolved).toHaveBeenCalledWith(null, "93.184.216.34", 4);
    expect(options!.rejectUnauthorized).not.toBe(false);
    expect(dns.lookup).toHaveBeenCalledTimes(1);
  });
  it("rejects a hostname when any resolved address is private", async () => {
    vi.mocked(dns.lookup).mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }, { address: "127.0.0.1", family: 4 }] as never);
    expect(await validateSafeCallbackUrl("https://customer.example/hook")).toMatchObject({ ok: false });
  });
});
