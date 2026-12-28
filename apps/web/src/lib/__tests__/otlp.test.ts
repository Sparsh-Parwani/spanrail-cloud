import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ db: {} }));

import { mapOtlpToSpanrailTraces } from "@/lib/otlp";
import { validateSafeCallbackUrl } from "@/lib/webhook-delivery";

describe("OTLP GenAI semantic conventions mapper & IPv6/IPv4 SSRF callback guard", () => {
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
    expect(trace.costMicrocents).toBe(1500);
    expect(trace.confidenceBps).toBeUndefined();
  });

  it("does not guess a confidence for a failed OTLP trace", () => {
    const mapped = mapOtlpToSpanrailTraces({
      resourceSpans: [{ scopeSpans: [{ spans: [{
        traceId: "4bf92f3577b34da6a3ce929d0e0e4736", spanId: "00f067aa0ba902b7", name: "tool.refund",
        startTimeUnixNano: "1765400000000000000", endTimeUnixNano: "1765400000420000000", status: { code: 2 },
      }] }] }],
    });
    expect(mapped.traces[0]).toMatchObject({ status: "error" });
    expect((mapped.traces[0] as Record<string, unknown>).confidenceBps).toBeUndefined();
  });

  it("blocks HTTP, localhost, IPv4 private/metadata/benchmarking, and bracketed IPv6 loopback/link-local/NAT64/multicast/compat SSRF URLs", async () => {
    expect((await validateSafeCallbackUrl("http://example.com/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://localhost/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://127.0.0.1/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://169.254.169.254/latest/meta-data/")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://10.0.0.1/internal")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://192.0.0.1/ietf")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://198.18.0.1/bench")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://198.19.255.255/bench")).ok).toBe(false);

    // Bracketed IPv6 SSRF bypass vectors
    expect((await validateSafeCallbackUrl("https://[::1]/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://[0:0:0:0:0:0:0:1]/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://[fe80::1]/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://[fe90::1]/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://[febf::ffff]/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://[ff02::1]/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://[64:ff9b::169.254.169.254]/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://[::127.0.0.1]/hook")).ok).toBe(false);
    expect((await validateSafeCallbackUrl("https://[::ffff:169.254.169.254]/hook")).ok).toBe(false);
  });
});