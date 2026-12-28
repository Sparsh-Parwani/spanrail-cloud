import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSpanrail, SpanrailHttpError } from "../index";

type Answer = Response | Error;
const pending = () => Response.json({ id: "cp-1", state: "PENDING_APPROVAL" });
const approved = () => Response.json({ id: "cp-1", state: "APPROVED" });
const created = () => Response.json({ checkpointId: "cp-1", traceId: "tr-1", state: "PENDING_APPROVAL", pollUrl: "/x" }, { status: 201 });

function clientAnswering(next: (call: number) => Answer) {
  const calls: { at: number; init: RequestInit }[] = [];
  const client = createSpanrail({
    apiKey: "test", baseUrl: "https://example.test", service: "test", flushIntervalMs: 0,
    fetch: (async (_url: unknown, init: RequestInit) => {
      calls.push({ at: Date.now(), init });
      const answer = next(calls.length);
      if (answer instanceof Error) throw answer;
      return answer;
    }) as typeof fetch,
  });
  return { client, calls };
}
const keyOf = (init: RequestInit) => (init.headers as Record<string, string>)["Idempotency-Key"];
const input = { toolName: "refund", riskReason: "Over the limit", proposedPayload: { amount_cents: 1 } };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("requestApproval", () => {
  it("tries again with the same key and body when no answer comes or the server is busy", async () => {
    const { client, calls } = clientAnswering((call) =>
      call === 1 ? new TypeError("fetch failed") : call === 2 ? new Response("", { status: 503 }) : created());
    const result = client.requestApproval(input);
    await vi.runAllTimersAsync();
    expect((await result).checkpointId).toBe("cp-1");
    expect(calls).toHaveLength(3);
    expect(keyOf(calls[0]!.init)).toMatch(/^sr_approval_/);
    expect(new Set(calls.map((call) => keyOf(call.init))).size).toBe(1);
    expect(new Set(calls.map((call) => call.init.body)).size).toBe(1);
  });

  it("uses the caller's key, keeps it out of the body, and gives each other call its own", async () => {
    const { client, calls } = clientAnswering(created);
    await client.requestApproval({ ...input, idempotencyKey: "refund-88412" });
    await client.requestApproval(input);
    await client.requestApproval(input);
    expect(keyOf(calls[0]!.init)).toBe("refund-88412");
    expect(calls[0]!.init.body).not.toContain("idempotencyKey");
    expect(keyOf(calls[1]!.init)).not.toBe(keyOf(calls[2]!.init));
  });

  it("does not repeat a request the server refused", async () => {
    const { client, calls } = clientAnswering(() => new Response("no", { status: 400 }));
    await expect(client.requestApproval(input)).rejects.toThrow("Spanrail requestApproval failed (HTTP 400): no");
    expect(calls).toHaveLength(1);
  });
});

describe("awaitApproval", () => {
  it("asks less often the longer it waits, up to the longest wait", async () => {
    const { client, calls } = clientAnswering((call) => (call < 12 ? pending() : approved()));
    const result = client.awaitApproval("cp-1", { timeoutMs: 3_600_000 });
    await vi.runAllTimersAsync();
    expect((await result).state).toBe("APPROVED");
    const waits = calls.slice(1).map((call, index) => call.at - calls[index]!.at);
    expect(waits.slice(0, 4)).toEqual([1500, 2250, 3375, 5062]);
    expect(waits.slice(-2)).toEqual([30_000, 30_000]);
  });

  it("keeps a fixed pace when both waits are the same", async () => {
    const { client, calls } = clientAnswering((call) => (call < 5 ? pending() : approved()));
    const result = client.awaitApproval("cp-1", { pollIntervalMs: 1000, maxPollIntervalMs: 1000 });
    await vi.runAllTimersAsync();
    await result;
    expect(calls.slice(1).map((call, index) => call.at - calls[index]!.at)).toEqual([1000, 1000, 1000, 1000]);
  });

  it("keeps waiting through a rate limit, a restart and a lost connection", async () => {
    const { client, calls } = clientAnswering((call) =>
      call === 1 ? new Response("", { status: 429, headers: { "Retry-After": "20" } })
        : call === 2 ? new Response("", { status: 502 })
          : call === 3 ? new TypeError("fetch failed") : approved());
    const result = client.awaitApproval("cp-1");
    await vi.runAllTimersAsync();
    expect((await result).state).toBe("APPROVED");
    expect(calls[1]!.at - calls[0]!.at).toBe(20_000);
  });

  it("stops at once for a wrong key, and asks a last time when the time is up", async () => {
    const refused = clientAnswering(() => new Response("", { status: 401 }));
    await expect(refused.client.awaitApproval("cp-1")).rejects.toBeInstanceOf(SpanrailHttpError);
    expect(refused.calls).toHaveLength(1);

    const slow = clientAnswering(pending);
    const startedAt = Date.now();
    const result = slow.client.awaitApproval("cp-1", { timeoutMs: 4000 });
    const check = expect(result).rejects.toThrow("Timed out waiting for approval on checkpoint cp-1.");
    await vi.runAllTimersAsync();
    await check;
    expect(slow.calls.at(-1)!.at - startedAt).toBe(4000);
  });

  it("ends a long wait as soon as the caller aborts", async () => {
    const { client } = clientAnswering(pending);
    const controller = new AbortController();
    const result = client.awaitApproval("cp-1", { pollIntervalMs: 60_000, signal: controller.signal });
    const check = expect(result).rejects.toThrow("aborted by caller");
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await check;
  });
});
