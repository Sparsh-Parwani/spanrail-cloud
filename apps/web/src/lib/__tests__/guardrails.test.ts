import { describe, expect, it } from "vitest";
import {
  applyInlineGuardrails,
  detectToolLoop,
  estimateCostMicrocents,
  redactPiiInString,
} from "@/lib/guardrails";

describe("inline guardrails pipeline (Pass 2/3 hardened)", () => {
  it("redacts Luhn-valid cards, emails, SSNs, and cloud/JWT/PEM secrets while preserving 13-digit timestamps & order IDs", () => {
    const raw = [
      "Contact maya@acme.test",
      "SSN 123-45-6789",
      "card 4242-4242-4242-4242",
      "ts=1765398400000",
      "order=ORD-1234567890123",
      "date=2026-12-10 20-26-00",
      "aws=" + "AKIA" + "IOSFODNN7EXAMPLE",
      "gh=" + "ghp" + "_123456789012345678901234567890123456",
      "polar=" + "polar" + "_oat_1234567890abcdef",
      "stripe=" + "sk_" + "live_1234567890abcdefghij",
      "slack=" + "xoxb" + "-1234567890-abcdefghij",
      "jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c3JfMSJ9.abc123def456ghi789",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
    ].join(" ");

    const res = redactPiiInString(raw);
    expect(res.text).toContain("[REDACTED_PII:EMAIL]");
    expect(res.text).toContain("[REDACTED_PII:SSN]");
    expect(res.text).toContain("[REDACTED_PII:CARD]");
    expect(res.text).toContain("[REDACTED_PII:PRIVATE_KEY]");
    expect(res.detectors.secret).toBe(6);

    // Must NEVER corrupt JS ms timestamps, order IDs, or date strings!
    expect(res.text).toContain("ts=1765398400000");
    expect(res.text).toContain("order=ORD-1234567890123");
    expect(res.text).toContain("date=2026-12-10 20-26-00");
    expect(res.text).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(res.text).not.toContain("ghp_123456");
    expect(res.text).not.toContain("polar_oat_");
  });

  it("detects identical repeated tool loops across intervening llm spans", () => {
    const spans = [
      { name: "llm.step_0", kind: "llm" as const, status: "ok" as const, startOffsetMs: 0, durationMs: 60, tokensIn: 100, tokensOut: 20, costMicrocents: 100, attributes: {} },
      { name: "tool.issue_refund", kind: "tool" as const, status: "ok" as const, startOffsetMs: 65, durationMs: 25, tokensIn: 0, tokensOut: 0, costMicrocents: 0, attributes: { input: { orderId: "ORD-1" } } },
      { name: "llm.step_1", kind: "llm" as const, status: "ok" as const, startOffsetMs: 95, durationMs: 60, tokensIn: 100, tokensOut: 20, costMicrocents: 100, attributes: {} },
      { name: "tool.issue_refund", kind: "tool" as const, status: "ok" as const, startOffsetMs: 160, durationMs: 25, tokensIn: 0, tokensOut: 0, costMicrocents: 0, attributes: { input: { orderId: "ORD-1" } } },
      { name: "llm.step_2", kind: "llm" as const, status: "ok" as const, startOffsetMs: 190, durationMs: 60, tokensIn: 100, tokensOut: 20, costMicrocents: 100, attributes: {} },
      { name: "tool.issue_refund", kind: "tool" as const, status: "ok" as const, startOffsetMs: 255, durationMs: 25, tokensIn: 0, tokensOut: 0, costMicrocents: 0, attributes: { input: { orderId: "ORD-1" } } },
    ];

    const check = detectToolLoop(spans);
    expect(check.detected).toBe(true);
    expect(check.reason).toContain("consecutive");

    const applied = applyInlineGuardrails(
      {
        externalTraceId: "tr_loop_interleaved",
        serviceName: "refund-agent",
        environment: "production",
        promptVersion: "v15",
        model: "gemini-3.8-flash",
        provider: "google",
        status: "ok",
        guardrailHit: null,
        latencyMs: 300,
        tokensIn: 300,
        tokensOut: 60,
        costMicrocents: 300,
        confidenceBps: 9000,
        tags: ["ops@acme.test"],
        startedAt: new Date(),
        spans,
      },
      {
        semanticCacheEnabled: true,
        piiRedactionEnabled: true,
        loopBreakerEnabled: true,
        hitlSpendThresholdCents: 50_000,
        hitlMinConfidenceBps: 8200,
        simFailureMode: false,
      }
    );

    expect(applied.loopBroken).toBe(true);
    expect(applied.trace.status).toBe("blocked");
    expect(applied.trace.guardrailHit).toBe("loop_broken");
    expect(applied.trace.tags).toContain("[REDACTED_PII:EMAIL]");
  });

  it("detects A-B-A-B alternating ping-pong tool cycles and argument-drift loops", () => {
    const pingPong = [
      { name: "tool.fetch_invoice", kind: "tool" as const, status: "ok" as const, startOffsetMs: 0, durationMs: 10, tokensIn: 0, tokensOut: 0, costMicrocents: 0, attributes: {} },
      { name: "llm.step_1", kind: "llm" as const, status: "ok" as const, startOffsetMs: 15, durationMs: 20, tokensIn: 0, tokensOut: 0, costMicrocents: 0, attributes: {} },
      { name: "tool.check_balance", kind: "tool" as const, status: "ok" as const, startOffsetMs: 40, durationMs: 10, tokensIn: 0, tokensOut: 0, costMicrocents: 0, attributes: {} },
      { name: "tool.fetch_invoice", kind: "tool" as const, status: "ok" as const, startOffsetMs: 60, durationMs: 10, tokensIn: 0, tokensOut: 0, costMicrocents: 0, attributes: {} },
      { name: "tool.check_balance", kind: "tool" as const, status: "ok" as const, startOffsetMs: 80, durationMs: 10, tokensIn: 0, tokensOut: 0, costMicrocents: 0, attributes: {} },
    ];
    expect(detectToolLoop(pingPong).detected).toBe(true);
    expect(detectToolLoop(pingPong).reason).toContain("ping-pong");

    const drift = Array.from({ length: 5 }, (_, idx) => ({
      name: "tool.sql_query",
      kind: "tool" as const,
      status: "ok" as const,
      startOffsetMs: idx * 30,
      durationMs: 15,
      tokensIn: 0,
      tokensOut: 0,
      costMicrocents: 0,
      attributes: { input: { attempt: idx + 1 } },
    }));
    expect(detectToolLoop(drift).detected).toBe(true);
    expect(detectToolLoop(drift).reason).toContain("argument-drift");
  });

  it("uses verified late-2026 gemini-3.8-flash rates (750 in / 3750 out microcents per 1k + cacheRead discount)", () => {
    expect(estimateCostMicrocents("gemini-3.8-flash", 1000, 1000)).toBe(4500);
    // With 800 cacheReadTokens (75% discount on cached input)
    expect(estimateCostMicrocents("gemini-3.8-flash", 1000, 0, 800)).toBe(300);
  });
});