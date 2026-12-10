import crypto from "node:crypto";
import { z } from "zod";
import { estimateCostMicrocents } from "@/lib/guardrails";

const otlpAnyValueSchema: z.ZodType<unknown> = z.lazy(() =>
  z.object({
    stringValue: z.string().optional(),
    intValue: z.union([z.string(), z.number()]).optional(),
    doubleValue: z.number().optional(),
    boolValue: z.boolean().optional(),
    arrayValue: z.object({ values: z.array(otlpAnyValueSchema).optional() }).optional(),
  })
);

const otlpAttrSchema = z.object({
  key: z.string(),
  value: otlpAnyValueSchema.optional(),
});

const otlpSpanSchema = z.object({
  traceId: z.string().min(1).max(64),
  spanId: z.string().min(1).max(64),
  parentSpanId: z.string().max(64).optional(),
  name: z.string().min(1).max(160),
  startTimeUnixNano: z.union([z.string(), z.number()]).optional(),
  endTimeUnixNano: z.union([z.string(), z.number()]).optional(),
  status: z
    .object({
      code: z.union([z.number(), z.string()]).optional(),
      message: z.string().optional(),
    })
    .optional(),
  attributes: z.array(otlpAttrSchema).optional(),
});

export const otlpPayloadSchema = z.object({
  resourceSpans: z
    .array(
      z.object({
        resource: z
          .object({
            attributes: z.array(otlpAttrSchema).optional(),
          })
          .optional(),
        scopeSpans: z
          .array(
            z.object({
              spans: z.array(otlpSpanSchema).max(64).optional(),
            })
          )
          .max(16)
          .optional(),
      })
    )
    .min(1)
    .max(20),
});

function unwrapAnyValue(val: unknown): unknown {
  if (!val || typeof val !== "object") return val;
  const v = val as Record<string, unknown>;
  if (typeof v.stringValue === "string") return v.stringValue;
  if (typeof v.intValue === "number") return v.intValue;
  if (typeof v.intValue === "string") {
    const n = Number(v.intValue);
    return Number.isFinite(n) ? n : v.intValue;
  }
  if (typeof v.doubleValue === "number") return v.doubleValue;
  if (typeof v.boolValue === "boolean") return v.boolValue;
  if (v.arrayValue && typeof v.arrayValue === "object") {
    const vals = (v.arrayValue as { values?: unknown[] }).values ?? [];
    return vals.map(unwrapAnyValue);
  }
  return null;
}

function attrsToRecord(attrs?: Array<{ key: string; value?: unknown }>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!attrs) return out;
  for (const attr of attrs) {
    out[attr.key] = unwrapAnyValue(attr.value);
  }
  return out;
}

function toUuidFromOtelId(raw: string): string {
  const hash = crypto.createHash("sha256").update(raw).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function parseNanoToMs(raw: string | number | undefined): number {
  if (raw === undefined) return Date.now();
  try {
    const ns = BigInt(String(raw));
    return Number(ns / BigInt(1_000_000));
  } catch {
    return Date.now();
  }
}

function normalizeProvider(raw: unknown): "google" | "openai" | "anthropic" | "deterministic" | "custom" {
  const str = String(raw ?? "").toLowerCase();
  if (str.includes("google") || str.includes("vertex") || str.includes("gemini")) return "google";
  if (str.includes("openai")) return "openai";
  if (str.includes("anthropic") || str.includes("claude")) return "anthropic";
  if (str.includes("deterministic")) return "deterministic";
  return "custom";
}

function inferSpanKind(
  opName: unknown,
  spanName: string
): "llm" | "tool" | "guardrail" | "retrieval" | "hitl" {
  const op = String(opName ?? "").toLowerCase();
  const name = spanName.toLowerCase();
  if (op === "execute_tool" || name.startsWith("tool.")) return "tool";
  if (op === "hitl" || name.startsWith("hitl.")) return "hitl";
  if (op === "guardrail" || name.startsWith("guardrail.")) return "guardrail";
  if (op === "embeddings" || op === "retrieve" || name.includes("retriev")) return "retrieval";
  return "llm";
}

/**
 * Converts OTLP/HTTP JSON resourceSpans (with OTel GenAI Semantic Conventions)
 * into Spanrail's canonical ingestBatchPayloadSchema shape.
 */
export function mapOtlpToSpanrailTraces(rawPayload: unknown): {
  traces: Array<Record<string, unknown>>;
} {
  const parsed = otlpPayloadSchema.parse(rawPayload);

  type Bucket = {
    externalTraceId: string;
    serviceName: string;
    environment: "production" | "staging" | "sandbox";
    model: string;
    provider: "google" | "openai" | "anthropic" | "deterministic" | "custom";
    minStartMs: number;
    maxEndMs: number;
    hasError: boolean;
    spans: Array<{
      id: string;
      parentSpanId: string | null;
      name: string;
      kind: "llm" | "tool" | "guardrail" | "retrieval" | "hitl";
      status: "ok" | "error" | "pending_approval" | "blocked" | "cached";
      startMs: number;
      durationMs: number;
      tokensIn: number;
      tokensOut: number;
      costMicrocents: number;
      attributes: Record<string, unknown>;
    }>;
  };

  const buckets = new Map<string, Bucket>();

  for (const rs of parsed.resourceSpans) {
    const resAttrs = attrsToRecord(rs.resource?.attributes);
    const serviceName = String(resAttrs["service.name"] ?? resAttrs["gen_ai.agent.name"] ?? "otel-agent");
    const envRaw = String(resAttrs["deployment.environment.name"] ?? resAttrs["deployment.environment"] ?? "production");
    const environment: "production" | "staging" | "sandbox" =
      envRaw === "staging" ? "staging" : envRaw === "sandbox" ? "sandbox" : "production";

    for (const ss of rs.scopeSpans ?? []) {
      for (const s of ss.spans ?? []) {
        const attrs = attrsToRecord(s.attributes);
        const startMs = parseNanoToMs(s.startTimeUnixNano);
        const endMs = Math.max(startMs, parseNanoToMs(s.endTimeUnixNano ?? s.startTimeUnixNano));
        const durationMs = Math.max(1, endMs - startMs);

        const model = String(
          attrs["gen_ai.request.model"] ?? attrs["gen_ai.response.model"] ?? "unknown-model"
        );
        const provider = normalizeProvider(
          attrs["gen_ai.provider.name"] ?? attrs["gen_ai.system"] ?? model
        );
        const tokensIn = Math.max(
          0,
          Math.round(Number(attrs["gen_ai.usage.input_tokens"] ?? attrs["gen_ai.usage.prompt_tokens"] ?? 0))
        );
        const tokensOut = Math.max(
          0,
          Math.round(Number(attrs["gen_ai.usage.output_tokens"] ?? attrs["gen_ai.usage.completion_tokens"] ?? 0))
        );
        const cacheRead = Math.max(
          0,
          Math.round(Number(attrs["gen_ai.usage.cache_read.input_tokens"] ?? 0))
        );
        const isError =
          s.status?.code === 2 || String(s.status?.code ?? "").toUpperCase() === "STATUS_CODE_ERROR";
        const kind = inferSpanKind(attrs["gen_ai.operation.name"], s.name);
        const costMicrocents =
          tokensIn > 0 || tokensOut > 0
            ? estimateCostMicrocents(model, tokensIn, tokensOut, cacheRead)
            : 0;

        let bucket = buckets.get(s.traceId);
        if (!bucket) {
          bucket = {
            externalTraceId: `otlp_${s.traceId.slice(0, 32)}`,
            serviceName,
            environment,
            model,
            provider,
            minStartMs: startMs,
            maxEndMs: endMs,
            hasError: isError,
            spans: [],
          };
          buckets.set(s.traceId, bucket);
        } else {
          bucket.minStartMs = Math.min(bucket.minStartMs, startMs);
          bucket.maxEndMs = Math.max(bucket.maxEndMs, endMs);
          if (isError) bucket.hasError = true;
          if (bucket.model === "unknown-model" && model !== "unknown-model") {
            bucket.model = model;
            bucket.provider = provider;
          }
        }

        bucket.spans.push({
          id: toUuidFromOtelId(`${s.traceId}:${s.spanId}`),
          parentSpanId: s.parentSpanId
            ? toUuidFromOtelId(`${s.traceId}:${s.parentSpanId}`)
            : null,
          name: s.name,
          kind,
          status: isError ? "error" : "ok",
          startMs,
          durationMs,
          tokensIn,
          tokensOut,
          costMicrocents,
          attributes: {
            ...attrs,
            otel_trace_id: s.traceId,
            otel_span_id: s.spanId,
          },
        });
      }
    }
  }

  return {
    traces: Array.from(buckets.values()).map((b) => {
      const tokensIn = b.spans.reduce((acc, s) => acc + s.tokensIn, 0);
      const tokensOut = b.spans.reduce((acc, s) => acc + s.tokensOut, 0);
      const costMicrocents = b.spans.reduce((acc, s) => acc + s.costMicrocents, 0);
      const latencyMs = Math.max(1, b.maxEndMs - b.minStartMs);

      return {
        externalTraceId: b.externalTraceId,
        serviceName: b.serviceName,
        environment: b.environment,
        promptVersion: "otlp",
        model: b.model,
        provider: b.provider,
        status: b.hasError ? "error" : "ok",
        latencyMs,
        tokensIn,
        tokensOut,
        costMicrocents,
        confidenceBps: b.hasError ? 5000 : 9500,
        tags: ["otlp", "gen_ai"],
        startedAt: new Date(b.minStartMs).toISOString(),
        spans: b.spans.map((s) => ({
          id: s.id,
          parentSpanId: s.parentSpanId,
          name: s.name,
          kind: s.kind,
          status: s.status,
          startOffsetMs: Math.max(0, s.startMs - b.minStartMs),
          durationMs: s.durationMs,
          tokensIn: s.tokensIn,
          tokensOut: s.tokensOut,
          costMicrocents: s.costMicrocents,
          attributes: s.attributes,
        })),
      };
    }),
  };
}