import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ db: {} }));

import { mapOtlpToSpanrailTraces } from "@/lib/otlp";
import { validateSafeCallbackUrl } from "@/lib/webhook-delivery";

describe("OTLP GenAI semantic conventions mapper & SSRF callback guard", () => {
  it("maps standard OTLP/HTTP resourceSpans with gen_ai.* attributes into Spanrail traces", () => {
    const t0Ns = String(1_765_400_000_000 * 1_000_000);
    const t1Ns = String((1_765_400_000_000 + 420) * 1_000_000);

    const mapped = mapOtlpToSpanrailTraces({
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "refund-agent" } },
              { key: "deployment.environment.name", value: { stringValue: "production" } },
            ],
          },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
                  spanId: "00f067aa0ba902b7",
                  name: "chat gemini-3.8-flash",
                  startTimeUnixNano: t0Ns,
                  endTimeUnixNano: t1Ns,
                  attributes: [
                    { key: "gen_ai.operation.name", value: { stringValue: "chat" } },
                    { key: "gen_ai.provider.name", value: { stringValue: "google" } },
                    { key: "gen_ai.request.model", value: { stringValue: "gemini-3.8-flash" } },
                    { key: "gen_ai.usage.input_tokens", value: { intValue: 1000 } },
                    { key: "gen_ai.usage.output_tokens", value: { intValue: 200 } },
                  ],
                },
                {
                  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
                  spanId: "11f067aa0ba902b8",
                  parentSpanId: "00f067aa0ba902b7",
                  name: "tool.issue_refund",
                  startTimeUnixNano: t0Ns,
                  endTimeUnixNano: t1Ns,
                  attributes: [
                    { key: "gen_ai.operation.name", value: { stringValue: "execute_tool" } },
                    { key: "gen_ai.tool.name", value: { stringValue: "issue_refund" } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    expect(mapped.traces).toHaveLength(1);
    const trace = mapped.traces[0] as Record<string, unknown>;
    expect(trace.serviceName).toBe("refund-agent");
    expect(trace.provider).toBe("google");
    expect(trace.model).toBe("gemini-3.8-flash");
    expect(trace.tokensIn).toBe(1000);
    expect(trace.tokensOut).toBe(200);
    expect(trace.costMicrocents).toBe(1500); // 750 + 750
    const mappedSpans = trace.spans as Array<{ kind: string; parentSpanId: string | null }>;
    expect(mappedSpans).toHaveLength(2);
    expect(mappedSpans[1]?.kind).toBe("tool");
    expect(mappedSpans[1]?.parentSpanId).toBeTruthy();
  });

  it("blocks HTTP, localhost, private RFC1918, and cloud metadata 169.254.169.254 callback URLs", async () => {
    expect((await validateSafeCallbackUrl("http://example.com/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://localhost/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://127.0.0.1/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://169.254.169.254/latest/meta-data/")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://10.0.0.1/internal")).ok).toBe(false);
  });
});