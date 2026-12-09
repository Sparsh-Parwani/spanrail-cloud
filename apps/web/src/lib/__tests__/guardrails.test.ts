import { describe, expect, it } from "vitest";
import { applyInlineGuardrails, detectToolLoop, redactPiiInString } from "@/lib/guardrails";

describe("inline guardrails pipeline", () => {
  it("redacts emails, SSNs, card numbers, and bearer/API secrets cleanly", () => {
    const raw =
      "Contact maya@acme.test SSN 123-45-6789 card 4242-4242-4242-4242 key sr_live_abc123456789xyz";
    const res = redactPiiInString(raw);
    expect(res.redactions).toBe(4);
    expect(res.text).toContain("[REDACTED_PII:EMAIL]");
    expect(res.text).toContain("[REDACTED_PII:SSN]");
    expect(res.text).toContain("[REDACTED_PII:CARD]");
    expect(res.text).toContain("[REDACTED_PII:SECRET]");
    expect(res.text).not.toContain("maya@acme.test");
    expect(res.text).not.toContain("123-45-6789");
  });

  it("blocks traces with > 4 consecutive identical tool calls when loop breaker is enabled", () => {
    const spans = Array.from({ length: 5 }, (_, idx) => ({
      name: "tool.issue_refund",
      kind: "tool" as const,
      status: "ok" as const,
      startOffsetMs: idx * 50,
      durationMs: 40,
      tokensIn: 0,
      tokensOut: 0,
      costMicrocents: 0,
      attributes: { attempt: idx + 1 },
    }));

    expect(detectToolLoop(spans)).toBe(true);

    const applied = applyInlineGuardrails(
      {
        externalTraceId: "tr_loop_test",
        serviceName: "refund-agent",
        environment: "production",
        promptVersion: "v15",
        model: "gemini-3.8-flash",
        provider: "google",
        status: "ok",
        guardrailHit: null,
        latencyMs: 300,
        tokensIn: 100,
        tokensOut: 50,
        costMicrocents: 100,
        confidenceBps: 9000,
        tags: [],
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
  });
});