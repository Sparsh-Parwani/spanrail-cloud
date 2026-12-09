import type {
  AISDKStepLike,
  EndTraceOptions,
  FlushResult,
  SpanInput,
  SpanrailClient,
  SpanrailConfig,
  StartTraceOptions,
  TraceHandle,
  WireSpanPayload,
  WireTracePayload,
} from "./types";

const MAX_SPAN_ATTRIBUTES_BYTES = 15_360;
const MAX_BATCH_BYTES = 220_000;

function generateUuid(): string {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function utf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

function capAttributes(attrs: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!attrs) return {};
  let serialized = "";
  try {
    serialized = JSON.stringify(attrs);
  } catch {
    return { _spanrail_error: "unserializable_attributes" };
  }

  if (utf8ByteLength(serialized) <= MAX_SPAN_ATTRIBUTES_BYTES) {
    return attrs;
  }

  const truncated: Record<string, unknown> = {
    _spanrail_truncated: true,
    _original_bytes: utf8ByteLength(serialized),
  };

  let usedBytes = utf8ByteLength(JSON.stringify(truncated));
  for (const [key, value] of Object.entries(attrs)) {
    const rawVal = typeof value === "string" ? value : JSON.stringify(value);
    const clippedVal =
      typeof rawVal === "string" && rawVal.length > 512
        ? `${rawVal.slice(0, 512)}...[truncated]`
        : value;
    const entryBytes = utf8ByteLength(JSON.stringify({ [key]: clippedVal }));
    if (usedBytes + entryBytes <= MAX_SPAN_ATTRIBUTES_BYTES) {
      truncated[key] = clippedVal;
      usedBytes += entryBytes;
    }
  }
  return truncated;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function tryUnrefTimer(handle: unknown): void {
  if (
    typeof handle === "object" &&
    handle !== null &&
    "unref" in handle &&
    typeof (handle as { unref?: unknown }).unref === "function"
  ) {
    (handle as { unref: () => void }).unref();
  }
}

export function createSpanrail(config: SpanrailConfig): SpanrailClient {
  const apiKey = config.apiKey?.trim() ?? "";
  const baseUrl = (config.baseUrl ?? "http://localhost:3000").replace(/\/+$/, "");
  const service = config.service.trim() || "default-agent";
  const environment = config.environment ?? "production";
  const batchSize = Math.max(1, Math.min(50, config.batchSize ?? 20));
  const flushIntervalMs = Math.max(0, config.flushIntervalMs ?? 5000);
  const maxRetries = Math.max(0, Math.min(5, config.maxRetries ?? 3));
  const retryBaseDelayMs = Math.max(10, config.retryBaseDelayMs ?? 200);
  const requestTimeoutMs = Math.max(500, config.requestTimeoutMs ?? 10_000);
  const fetchImpl = config.fetch ?? globalThis.fetch;

  const queue: WireTracePayload[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  if (flushIntervalMs > 0 && typeof setInterval === "function") {
    timer = setInterval(() => {
      if (queue.length > 0) {
        void flush();
      }
    }, flushIntervalMs);
    tryUnrefTimer(timer);
  }

  async function sendBatch(batch: WireTracePayload[]): Promise<FlushResult> {
    if (batch.length === 0) {
      return { sent: 0, failed: 0, attempts: 0, idempotencyKey: null };
    }

    const idempotencyKey = `sr_batch_${generateUuid()}`;
    const body = JSON.stringify({ traces: batch });

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...(config.headers ?? {}),
    };

    let attempts = 0;
    let lastStatus: number | undefined;
    let lastError: string | undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      attempts = attempt + 1;
      try {
        const signal =
          typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
            ? AbortSignal.timeout(requestTimeoutMs)
            : undefined;

        const response = await fetchImpl(`${baseUrl}/api/v1/traces`, {
          method: "POST",
          headers,
          body,
          signal,
        });

        lastStatus = response.status;
        if (response.ok) {
          return {
            sent: batch.length,
            failed: 0,
            attempts,
            idempotencyKey,
            status: response.status,
          };
        }

        const errText = await response.text().catch(() => "");
        lastError = `HTTP ${response.status}${errText ? `: ${errText.slice(0, 200)}` : ""}`;

        if (!isRetryableStatus(response.status) || attempt === maxRetries) {
          return {
            sent: 0,
            failed: batch.length,
            attempts,
            idempotencyKey,
            status: response.status,
            error: lastError,
          };
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (attempt === maxRetries) {
          return {
            sent: 0,
            failed: batch.length,
            attempts,
            idempotencyKey,
            status: lastStatus,
            error: lastError,
          };
        }
      }

      const backoff = retryBaseDelayMs * Math.pow(2, attempt);
      const jitter = Math.floor(Math.random() * Math.max(10, Math.round(backoff * 0.25)));
      await sleep(backoff + jitter);
    }

    return {
      sent: 0,
      failed: batch.length,
      attempts,
      idempotencyKey,
      status: lastStatus,
      error: lastError ?? "Unknown flush error",
    };
  }

  async function flush(): Promise<FlushResult> {
    if (queue.length === 0) {
      return { sent: 0, failed: 0, attempts: 0, idempotencyKey: null };
    }

    const totalResult: FlushResult = {
      sent: 0,
      failed: 0,
      attempts: 0,
      idempotencyKey: null,
    };

    while (queue.length > 0) {
      const batch: WireTracePayload[] = [];
      let batchBytes = 32;

      while (queue.length > 0 && batch.length < batchSize) {
        const nextItem = queue[0];
        if (!nextItem) break;
        const itemBytes = utf8ByteLength(JSON.stringify(nextItem));
        if (batch.length > 0 && batchBytes + itemBytes > MAX_BATCH_BYTES) {
          break;
        }
        queue.shift();
        batch.push(nextItem);
        batchBytes += itemBytes;
      }

      const res = await sendBatch(batch);
      totalResult.sent += res.sent;
      totalResult.failed += res.failed;
      totalResult.attempts += res.attempts;
      totalResult.idempotencyKey = res.idempotencyKey;
      totalResult.status = res.status;
      if (res.error) {
        totalResult.error = res.error;
      }
    }

    return totalResult;
  }

  function enqueue(trace: WireTracePayload): void {
    if (closed) return;
    queue.push(trace);
    if (queue.length >= batchSize) {
      void flush();
    }
  }

  function startTrace(options: StartTraceOptions): TraceHandle {
    const startClockMs = Date.now();
    const externalTraceId = options.externalTraceId ?? `tr_sdk_${generateUuid().replace(/-/g, "").slice(0, 16)}`;
    const rootSpanId = generateUuid();
    const traceSpans: WireSpanPayload[] = [];
    let ended = false;
    const startedAtIso =
      options.startedAt instanceof Date
        ? options.startedAt.toISOString()
        : typeof options.startedAt === "string"
          ? options.startedAt
          : new Date(startClockMs).toISOString();

    const handle: TraceHandle = {
      externalTraceId,
      rootSpanId,
      span(input: SpanInput): string {
        const spanId = input.id ?? generateUuid();
        const computedOffset =
          typeof input.startOffsetMs === "number"
            ? Math.max(0, Math.round(input.startOffsetMs))
            : Math.max(0, Date.now() - startClockMs);

        traceSpans.push({
          id: spanId,
          parentSpanId: input.parentSpanId === undefined ? rootSpanId : input.parentSpanId,
          name: input.name,
          kind: input.kind,
          status: input.status ?? "ok",
          startOffsetMs: computedOffset,
          durationMs: Math.max(0, Math.round(input.durationMs)),
          tokensIn: Math.max(0, Math.round(input.tokensIn ?? 0)),
          tokensOut: Math.max(0, Math.round(input.tokensOut ?? 0)),
          costMicrocents: Math.max(0, Math.round(input.costMicrocents ?? 0)),
          attributes: capAttributes(input.attributes),
        });
        return spanId;
      },
      end(endOptions?: EndTraceOptions): WireTracePayload {
        if (ended) {
          throw new Error(`Trace ${externalTraceId} has already been ended.`);
        }
        ended = true;

        const totalLatencyMs = Math.max(
          1,
          Math.round(endOptions?.latencyMs ?? Date.now() - startClockMs)
        );
        const aggregatedTokensIn =
          endOptions?.tokensIn ??
          traceSpans.reduce((sum, s) => sum + s.tokensIn, 0);
        const aggregatedTokensOut =
          endOptions?.tokensOut ??
          traceSpans.reduce((sum, s) => sum + s.tokensOut, 0);
        const aggregatedCost =
          endOptions?.costMicrocents ??
          traceSpans.reduce((sum, s) => sum + s.costMicrocents, 0);

        const finalStatus = endOptions?.status ?? "ok";

        const rootSpan: WireSpanPayload = {
          id: rootSpanId,
          parentSpanId: null,
          name: options.name ?? `${service}.execute`,
          kind: "llm",
          status: finalStatus,
          startOffsetMs: 0,
          durationMs: totalLatencyMs,
          tokensIn: aggregatedTokensIn,
          tokensOut: aggregatedTokensOut,
          costMicrocents: aggregatedCost,
          attributes: capAttributes({
            service,
            prompt_version: options.promptVersion ?? "v15",
            model: options.model,
            provider: options.provider,
          }),
        };

        const payload: WireTracePayload = {
          externalTraceId,
          serviceName: service,
          environment,
          promptVersion: options.promptVersion ?? "v15",
          model: options.model,
          provider: options.provider,
          status: finalStatus,
          guardrailHit: endOptions?.guardrailHit ?? null,
          latencyMs: totalLatencyMs,
          tokensIn: aggregatedTokensIn,
          tokensOut: aggregatedTokensOut,
          costMicrocents: aggregatedCost,
          confidenceBps: Math.max(0, Math.min(10_000, Math.round(endOptions?.confidenceBps ?? options.confidenceBps ?? 9500))),
          tags: Array.from(new Set([...(options.tags ?? []), ...(endOptions?.tags ?? [])])),
          startedAt: startedAtIso,
          spans: [rootSpan, ...traceSpans],
        };

        enqueue(payload);
        return payload;
      },
    };

    return handle;
  }

  async function shutdown(): Promise<FlushResult> {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    const res = await flush();
    closed = true;
    return res;
  }

  return {
    startTrace,
    enqueue,
    flush,
    shutdown,
    pendingCount: () => queue.length,
  };
}

export function createAISDKObserver(
  trace: TraceHandle,
  options?: { model?: string; costEstimator?: (tokensIn: number, tokensOut: number) => number }
) {
  let stepCursor = 0;

  return (step: AISDKStepLike): void => {
    const stepIdx = step.stepNumber ?? stepCursor;
    stepCursor += 1;

    const tokensIn = Math.max(0, Math.round(step.usage?.inputTokens ?? 0));
    const tokensOut = Math.max(0, Math.round(step.usage?.outputTokens ?? 0));
    const stepMs = Math.max(
      1,
      Math.round(step.performance?.responseTimeMs ?? step.performance?.stepTimeMs ?? 180)
    );
    const costMicrocents = options?.costEstimator
      ? options.costEstimator(tokensIn, tokensOut)
      : Math.round((tokensIn * 200 + tokensOut * 800) / 1000);

    const llmSpanId = trace.span({
      name: `llm.step_${stepIdx}${options?.model ? ` (${options.model})` : ""}`,
      kind: "llm",
      status: step.finishReason === "error" ? "error" : "ok",
      durationMs: stepMs,
      tokensIn,
      tokensOut,
      costMicrocents,
      attributes: {
        step_number: stepIdx,
        finish_reason: step.finishReason ?? "stop",
        tool_call_count: step.toolCalls?.length ?? 0,
      },
    });

    if (step.toolCalls && step.toolCalls.length > 0) {
      for (const tc of step.toolCalls) {
        const toolMs =
          (tc.toolCallId ? step.performance?.toolExecutionMs?.[tc.toolCallId] : undefined) ?? 42;
        trace.span({
          parentSpanId: llmSpanId,
          name: `tool.${tc.toolName}`,
          kind: "tool",
          status: "ok",
          durationMs: Math.max(1, Math.round(toolMs)),
          attributes: {
            tool_name: tc.toolName,
            tool_call_id: tc.toolCallId ?? null,
            input: tc.input ?? tc.args ?? {},
          },
        });
      }
    }
  };
}