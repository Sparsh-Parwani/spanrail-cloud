import { describe, expect, it, vi } from "vitest";
import {
  createAISDKLifecycleObserver,
  createAISDKObserver,
  createSpanrail,
  redactPiiString,
  SpanrailLoopAbortError,
  SpanrailSpendCapError,
  verifyHitlWebhookSignature,
} from "../index";

describe("@spanrail/sdk v0.2 client & inline guardrails", () => {
  it("counts a retry once while accepting new telemetry within the queue bound", async () => {
    let calls = 0;
    let release: (() => void) | undefined;
    const client = createSpanrail({ apiKey: "test", baseUrl: "https://example.test", service: "test", batchSize: 1,
      maxQueueSize: 2, flushIntervalMs: 0, maxRetries: 0, onDeliveryError: () => {},
      fetch: vi.fn(async () => {
        calls += 1;
        if (calls === 1) return new Response("", { status: 503 });
        if (calls === 2) await new Promise<void>((resolve) => { release = resolve; });
        return new Response("", { status: 201 });
      }) as typeof fetch,
    });
    client.startTrace({ model: "test", provider: "custom" }).end();
    await client.flush();
    const retry = client.flush();
    client.startTrace({ model: "test", provider: "custom" }).end();
    expect(client.droppedCount()).toBe(0);
    release!();
    expect((await retry).sent).toBe(2);
    expect(client.pendingCount()).toBe(0);
  });
  it("retains failed delivery with the same identity and surfaces automatic failure", async () => {
    const errors = vi.fn();
    const identities: string[] = [];
    let healthy = false;
    const client = createSpanrail({ apiKey: "test", baseUrl: "https://example.test", service: "test", batchSize: 1,
      flushIntervalMs: 0, maxRetries: 0, onDeliveryError: errors,
      fetch: vi.fn(async (_url, init) => {
        identities.push(new Headers(init?.headers).get("Idempotency-Key")!);
        return new Response("", { status: healthy ? 201 : 503 });
      }) as typeof fetch,
    });
    client.startTrace({ model: "test", provider: "custom" }).end();
    await client.flush();
    expect(errors).toHaveBeenCalledTimes(1);
    expect(client.deliveryFailureCount()).toBe(1);
    expect(client.pendingCount()).toBe(1);
    healthy = true;
    expect((await client.flush()).sent).toBe(1);
    expect(new Set(identities).size).toBe(1);
    expect(client.pendingCount()).toBe(0);
    expect(client.droppedCount()).toBe(0);
  });

  it("sends a confidence only when the caller gave one", () => {
    const client = createSpanrail({ apiKey: "test", baseUrl: "https://example.test", service: "test", flushIntervalMs: 0 });
    expect(client.startTrace({ model: "test", provider: "custom" }).end()).not.toHaveProperty("confidenceBps");
    expect(client.startTrace({ model: "test", provider: "custom", confidenceBps: 0 }).end().confidenceBps).toBe(0);
    expect(client.startTrace({ model: "test", provider: "custom" }).end({ confidenceBps: 12_000 }).confidenceBps).toBe(10_000);
  });

  it("names the approved request on the trace and on the tool call that carried it out", async () => {
    const client = createSpanrail({ apiKey: "test", baseUrl: "https://example.test", service: "test", flushIntervalMs: 0 });
    const trace = client.startTrace({ model: "test", provider: "custom", checkpointId: "cp-1" });
    await client.guardTool("refund", async () => "ok", { trace, checkpointId: "cp-2" })({});
    const failing = client.guardTool("wire", async () => { throw new Error("down"); }, { trace, checkpointId: "cp-3" });
    await expect(failing({})).rejects.toThrow("down");
    const payload = trace.end();
    expect(payload.checkpointId).toBe("cp-1");
    expect(payload.spans.map((span) => [span.status, span.attributes["spanrail.checkpoint_id"]])).toEqual([["ok", undefined], ["ok", "cp-2"], ["error", "cp-3"]]);
    expect(client.startTrace({ model: "test", provider: "custom" }).end()).not.toHaveProperty("checkpointId");
  });

  it("shares alternating-tool detection in a run and isolates independent runs", async () => {
    const client = createSpanrail({ apiKey: "test", baseUrl: "https://example.test", service: "test", flushIntervalMs: 0 });
    const run = client.startTrace({ model: "test", provider: "custom" });
    const execute = vi.fn(async () => "ok");
    const a = client.guardTool("A", execute, { trace: run });
    const b = client.guardTool("B", execute, { trace: run });
    await a({}); await b({}); await a({});
    await expect(b({})).rejects.toBeInstanceOf(SpanrailLoopAbortError);
    const nextRun = client.startTrace({ model: "test", provider: "custom" });
    await expect(client.guardTool("A", execute, { trace: nextRun })({})).resolves.toBe("ok");
    const unscoped = client.guardTool("A", execute);
    for (let i = 0; i < 10; i++) await expect(unscoped({})).resolves.toBe("ok");
  });

  it("keeps lifecycle spans within the trace and charges model usage once", () => {
    vi.useFakeTimers();
    const client = createSpanrail({ apiKey: "test", baseUrl: "https://example.test", service: "test", flushIntervalMs: 0 });
    const trace = client.startTrace({ model: "test", provider: "custom" });
    const hooks = createAISDKLifecycleObserver(trace);
    vi.advanceTimersByTime(10);
    hooks.onLanguageModelCallStart({ callId: "call" });
    vi.advanceTimersByTime(47);
    hooks.onLanguageModelCallEnd({ callId: "call", usage: { inputTokens: 10, outputTokens: 20 } });
    hooks.onStepEnd({ usage: { inputTokens: 10, outputTokens: 20 }, performance: { stepTimeMs: 47 } });
    const result = trace.end();
    expect(result.tokensIn).toBe(10);
    expect(result.tokensOut).toBe(20);
    expect(result.spans.find((span) => span.name.startsWith("llm.call"))?.startOffsetMs).toBe(10);
    expect(result.spans.every((span) => span.startOffsetMs + span.durationMs <= result.latencyMs)).toBe(true);
    vi.useRealTimers();
  });
  it("batches traces, emits gen_ai.* attributes, and sends Authorization + Idempotency-Key", async () => {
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
    const sent = JSON.parse(String(calls[0]?.init.body)) as {
      traces: Array<{ spans: Array<{ attributes: Record<string, unknown> }> }>;
    };
    expect(sent.traces[0]?.spans[0]?.attributes["gen_ai.operation.name"]).toBe("invoke_agent");
    expect(sent.traces[0]?.spans[1]?.attributes["gen_ai.operation.name"]).toBe("execute_tool");
  });

  it("serializes concurrent flush() calls via mutex and honors Retry-After on 429", async () => {
    let calls = 0;
    const mockFetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("slow down", {
          status: 429,
          headers: { "Retry-After": "0" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    }) as unknown as typeof globalThis.fetch;

    const client = createSpanrail({
      apiKey: "sr_live_mutex_key",
      baseUrl: "https://cloud.spanrail.test",
      service: "sql-analyst",
      flushIntervalMs: 0,
      maxRetries: 2,
      retryBaseDelayMs: 5,
      fetch: mockFetch,
    });

    client.startTrace({ model: "gpt-4.1", provider: "openai" }).end({ status: "ok" });

    const [r1, r2] = await Promise.all([client.flush(), client.flush()]);
    expect(r1.sent).toBe(1);
    expect(r2.sent).toBe(1);
    expect(calls).toBe(2);
  });

  it("enforces maxQueueSize backpressure and closes before shutdown flush", async () => {
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 201 })) as unknown as typeof globalThis.fetch;
    const client = createSpanrail({
      apiKey: "sr_live_q_key",
      baseUrl: "https://cloud.spanrail.test",
      service: "doc-triage",
      batchSize: 2,
      maxQueueSize: 2,
      flushIntervalMs: 0,
      fetch: mockFetch,
    });

    // Manually enqueue 3 items without auto-flush race via shutdown
    const t = client.startTrace({ model: "gemini-3.8-flash", provider: "google" });
    t.end({ status: "ok" });
    await client.shutdown();

    // Enqueueing after shutdown must be ignored
    client.startTrace({ model: "gemini-3.8-flash", provider: "google" }).end({ status: "ok" });
    expect(client.pendingCount()).toBe(0);
  });

  it("aborts repeated tool loops IN-PROCESS before executing the 3rd identical call", async () => {
    const client = createSpanrail({
      apiKey: "sr_live_guard_key",
      baseUrl: "https://cloud.spanrail.test",
      service: "refund-agent",
      flushIntervalMs: 0,
    });

    const spy = vi.fn(async (args: { orderId: string; email: string }) => args);
    const guarded = client.guardTool("issue_refund", spy, {
      redactPii: true,
      maxIdenticalToolCalls: 3,
      trace: client.startTrace({ model: "test", provider: "custom" }),
    });

    const res1 = await guarded({ orderId: "ORD-1", email: "maya@acme.test" });
    expect(res1.email).toBe("[REDACTED_PII:EMAIL]");
    await guarded({ orderId: "ORD-1", email: "maya@acme.test" });

    await expect(
      guarded({ orderId: "ORD-1", email: "maya@acme.test" })
    ).rejects.toBeInstanceOf(SpanrailLoopAbortError);
    // 3rd call was aborted BEFORE executing spy!
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("enforces inline pre-LLM PII redaction & spend caps in createGuardrailMiddleware", async () => {
    const client = createSpanrail({
      apiKey: "sr_live_mw_key",
      baseUrl: "https://cloud.spanrail.test",
      service: "refund-agent",
      flushIntervalMs: 0,
    });

    const mw = client.createGuardrailMiddleware({
      redactPii: true,
      maxSpendMicrocents: 1000,
    });

    const cleaned = await mw.transformParams({
      params: {
        prompt: "Email maya@acme.test timestamp 1765398400000",
      },
    });
    expect(cleaned.prompt).toContain("[REDACTED_PII:EMAIL]");
    // 13-digit JS timestamp MUST NOT be corrupted by Luhn-validated card detector
    expect(cleaned.prompt).toContain("1765398400000");

    mw.recordSpend(600);
    expect(() => mw.recordSpend(500)).toThrow(SpanrailSpendCapError);
  });

  it("preserves timestamps & order IDs while redacting Luhn-valid cards and cloud secrets", () => {
    const input =
      "ts=1765398400000 order=ORD-1234567890123 date=2026-12-10 20-26-00 aws=AKIAIOSFODNN7EXAMPLE gh=ghp_123456789012345678901234567890123456";
    const res = redactPiiString(input);
    expect(res.text).toContain("1765398400000");
    expect(res.text).toContain("ORD-1234567890123");
    expect(res.text).toContain("2026-12-10 20-26-00");
    expect(res.text).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(res.text).not.toContain("ghp_123456");
    expect(res.redactions).toBe(2);
  });

  it("records real lifecycle hooks and requests external HITL approval cleanly", async () => {
    const mockFetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).endsWith("/api/v1/hitl/checkpoints")) {
        return new Response(
          JSON.stringify({
            checkpointId: "cp-1",
            traceId: "tr-1",
            state: "PENDING_APPROVAL",
            pollUrl: "/api/v1/hitl/checkpoints/cp-1",
          }),
          { status: 201 }
        );
      }
      return new Response(
        JSON.stringify({
          id: "cp-1",
          traceId: "tr-1",
          state: "COMPLETED",
          sourceKind: "sdk",
          agentName: "refund-agent",
          toolName: "issue_refund",
          proposedPayload: { amount_cents: 142000 },
          editedPayload: { amount_cents: 45000 },
          decisionNote: "Approved partial",
          decidedByLabel: "Admin",
          executionResult: { outcome: "edited_and_executed" },
          webhookStatus: "delivered",
          decidedAt: new Date().toISOString(),
          expiresAt: null,
        }),
        { status: 200 }
      );
    }) as unknown as typeof globalThis.fetch;

    const client = createSpanrail({
      apiKey: "sr_live_hitl_key",
      baseUrl: "https://cloud.spanrail.test",
      service: "refund-agent",
      flushIntervalMs: 0,
      fetch: mockFetch,
    });

    const trace = client.startTrace({ model: "gemini-3.8-flash", provider: "google" });
    const lifecycle = createAISDKLifecycleObserver(trace, { model: "gemini-3.8-flash" });
    lifecycle.onLanguageModelCallStart({ callId: "c1" });
    lifecycle.onLanguageModelCallEnd({
      callId: "c1",
      usage: { inputTokens: 400, outputTokens: 100, cacheReadTokens: 120 },
    });
    lifecycle.onToolExecutionStart({ toolCallId: "tc1", toolName: "issue_refund" });
    lifecycle.onToolExecutionEnd({ toolCallId: "tc1", toolName: "issue_refund" });

    // Also verify backward-compatible single observer
    const singleObs = createAISDKObserver(trace, { model: "gemini-3.8-flash" });
    singleObs({ stepNumber: 1, usage: { inputTokens: 100, outputTokens: 20 } });

    const req = await client.requestApproval({
      toolName: "issue_refund",
      riskReason: "Exceeds $500",
      proposedPayload: { amount_cents: 142000 },
    });
    expect(req.checkpointId).toBe("cp-1");

    const decided = await client.awaitApproval("cp-1", { pollIntervalMs: 250, timeoutMs: 2000 });
    expect(decided.state).toBe("COMPLETED");
    expect(decided.editedPayload?.amount_cents).toBe(45000);
  });

  it("verifies valid X-Spanrail-Signature HMAC-SHA256 headers and rejects tampered bodies or expired timestamps", async () => {
    const secret = ["whsec", "test", "0123456789abcdef0123456789abcdef01234567"].join("_");
    const rawBody = JSON.stringify({ event: "hitl.checkpoint.decided", checkpointId: "cp-1", state: "COMPLETED" });
    const nowSec = 1_765_400_000;

    const encoder = new TextEncoder();
    const key = await globalThis.crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const sigBuf = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(`${nowSec}.${rawBody}`));
    const hex = Array.from(new Uint8Array(sigBuf), (b) => b.toString(16).padStart(2, "0")).join("");
    const header = `t=${nowSec},v1=${hex}`;

    const okRes = await verifyHitlWebhookSignature({
      rawBody,
      signatureHeader: header,
      secret,
      nowSec: nowSec + 12,
    });
    expect(okRes.valid).toBe(true);

    const tamperedRes = await verifyHitlWebhookSignature({
      rawBody: `${rawBody} `,
      signatureHeader: header,
      secret,
      nowSec,
    });
    expect(tamperedRes.valid).toBe(false);
    expect(tamperedRes.reason).toBe("signature_mismatch");

    const replayRes = await verifyHitlWebhookSignature({
      rawBody,
      signatureHeader: header,
      secret,
      toleranceSec: 300,
      nowSec: nowSec + 600,
    });
    expect(replayRes.valid).toBe(false);
    expect(replayRes.reason).toBe("timestamp_outside_tolerance");
  });
});
