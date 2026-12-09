import { describe, expect, it, vi } from "vitest";
import { createAISDKObserver, createSpanrail } from "../index";

describe("@spanrail/sdk client", () => {
  it("batches traces and sends Authorization + Idempotency-Key headers", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ ok: true, insertedCount: 2 }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof globalThis.fetch;

    const client = createSpanrail({
      apiKey: "sr_live_test_key_123",
      baseUrl: "https://cloud.spanrail.test",
      service: "refund-agent",
      environment: "production",
      batchSize: 10,
      flushIntervalMs: 0,
      fetch: mockFetch,
    });

    const t1 = client.startTrace({ model: "gemini-3.8-flash", provider: "google" });
    t1.span({ name: "tool.issue_refund", kind: "tool", durationMs: 45 });
    t1.end({ status: "ok" });

    const t2 = client.startTrace({ model: "gpt-4.1-mini", provider: "openai" });
    t2.end({ status: "cached", guardrailHit: "semantic_cache" });

    expect(client.pendingCount()).toBe(2);
    const result = await client.flush();

    expect(result.sent).toBe(2);
    expect(result.failed).toBe(0);
    expect(result.attempts).toBe(1);
    expect(result.idempotencyKey).toMatch(/^sr_batch_/);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://cloud.spanrail.test/api/v1/traces");

    const hdrs = calls[0]?.init.headers as Record<string, string>;
    expect(hdrs.Authorization).toBe("Bearer sr_live_test_key_123");
    expect(hdrs["Idempotency-Key"]).toBe(result.idempotencyKey);
  });

  it("retries 429 and 503 with exponential backoff while preserving the same Idempotency-Key", async () => {
    const seenKeys: string[] = [];
    let attempt = 0;

    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempt += 1;
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      seenKeys.push(hdrs["Idempotency-Key"] ?? "");

      if (attempt === 1) {
        return new Response("rate limited", { status: 429 });
      }
      if (attempt === 2) {
        return new Response("upstream unavailable", { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    }) as unknown as typeof globalThis.fetch;

    const client = createSpanrail({
      apiKey: "sr_live_retry_key",
      service: "sql-analyst",
      flushIntervalMs: 0,
      maxRetries: 3,
      retryBaseDelayMs: 10,
      fetch: mockFetch,
    });

    const t = client.startTrace({ model: "gpt-4.1", provider: "openai" });
    t.end({ status: "ok" });

    const result = await client.flush();
    expect(result.sent).toBe(1);
    expect(result.attempts).toBe(3);
    expect(seenKeys).toHaveLength(3);
    expect(new Set(seenKeys).size).toBe(1);
  });

  it("caps oversized span attributes above 16 KB safely", async () => {
    let sentBody = "";
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      sentBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    }) as unknown as typeof globalThis.fetch;

    const client = createSpanrail({
      apiKey: "sr_live_cap_key",
      service: "doc-triage",
      flushIntervalMs: 0,
      fetch: mockFetch,
    });

    const t = client.startTrace({ model: "gemini-3.8-flash", provider: "google" });
    t.span({
      name: "retrieval.large_blob",
      kind: "retrieval",
      durationMs: 30,
      attributes: {
        huge_doc: "X".repeat(25_000),
      },
    });
    t.end({ status: "ok" });

    const res = await client.flush();
    expect(res.sent).toBe(1);

    const parsed = JSON.parse(sentBody) as {
      traces: Array<{ spans: Array<{ attributes: Record<string, unknown> }> }>;
    };
    const childAttrs = parsed.traces[0]?.spans[1]?.attributes;
    expect(childAttrs?._spanrail_truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(childAttrs), "utf8")).toBeLessThanOrEqual(16_384);
  });

  it("records Vercel AI SDK 7+ steps via createAISDKObserver", () => {
    const client = createSpanrail({
      apiKey: "sr_live_obs_key",
      service: "refund-agent",
      flushIntervalMs: 0,
      batchSize: 50,
    });

    const trace = client.startTrace({ model: "gemini-3.8-flash", provider: "google" });
    const observer = createAISDKObserver(trace, { model: "gemini-3.8-flash" });

    observer({
      stepNumber: 0,
      finishReason: "tool-calls",
      usage: { inputTokens: 820, outputTokens: 140 },
      toolCalls: [{ toolName: "issue_refund", toolCallId: "tc_1", input: { amount_cents: 142000 } }],
      performance: { responseTimeMs: 310, toolExecutionMs: { tc_1: 65 } },
    });

    const payload = trace.end({ status: "pending_approval", guardrailHit: "hitl_pause" });
    // Root span + LLM step span + Tool call span
    expect(payload.spans).toHaveLength(3);
    expect(payload.tokensIn).toBe(820);
    expect(payload.tokensOut).toBe(140);
    expect(payload.spans[2]?.name).toBe("tool.issue_refund");
  });
});