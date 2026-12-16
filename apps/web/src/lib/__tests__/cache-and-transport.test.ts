import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { buildSemanticCacheKey } from "@/dal/semantic-cache";
import { invokeAction } from "@/lib/action-transport";

describe("cache identity and unknown write outcomes", () => {
  it("does not equate different providers, simulation, punctuation or Unicode prompts", () => {
    const input = { serviceName: "refund", model: "model-a", promptVersion: "v1", prompt: "Refund $500?", provenance: "provider:openai" };
    const key = buildSemanticCacheKey(input);
    for (const patch of [{ model: "model-b" }, { provenance: "provider:google" }, { provenance: "simulation" }, { prompt: "Refund $500!" }, { prompt: "Refund $500? 日本" }]) {
      expect(buildSemanticCacheKey({ ...input, ...patch })).not.toBe(key);
    }
  });
  it("distinguishes a rejected transport from a known failed write", async () => {
    expect(await invokeAction(async () => { throw new TypeError("Failed to fetch"); })).toMatchObject({ ok: false, code: "TRANSPORT_UNKNOWN" });
    expect(await invokeAction(async () => ({ ok: false, code: "CONFLICT", error: "Already decided" }))).toMatchObject({ ok: false, code: "CONFLICT" });
  });
});
