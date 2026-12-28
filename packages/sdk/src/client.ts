import {
  createInlineLoopTracker,
  redactPiiDeep,
  SpanrailSpendCapError,
} from "./guardrails";
import {
  createTraceSpool,
  unwatchPendingClient,
  watchPendingClient,
  type PendingClient,
  type TraceBatch,
} from "./exit";
import {
  isRetryableError,
  isRetryableStatus,
  parseRetryAfterMs,
  sleepUnlessAborted,
  SpanrailHttpError,
} from "./http";
import type {
  AISDKLifecycleHooks,
  AISDKStepLike,
  ApprovalCheckpointStatus,
  AwaitApprovalOptions,
  EndTraceOptions,
  FlushResult,
  InlineGuardrailOptions,
  RequestApprovalInput,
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

function defaultEstimateMicrocents(model: string, tokensIn: number, tokensOut: number): number {
  const lower = model.toLowerCase();
  if (lower.includes("gemini-3.8-flash")) {
    return Math.round((tokensIn * 750 + tokensOut * 3750) / 1000);
  }
  if (lower.includes("claude")) {
    return Math.round((tokensIn * 3000 + tokensOut * 15000) / 1000);
  }
  if (lower.includes("gpt-4.1-mini")) {
    return Math.round((tokensIn * 400 + tokensOut * 1600) / 1000);
  }
  return Math.round((tokensIn * 750 + tokensOut * 3000) / 1000);
}

export function createSpanrail(config: SpanrailConfig): SpanrailClient {
  const apiKey = config.apiKey?.trim() ?? "";
  if (!config.baseUrl && typeof console !== "undefined") {
    console.warn(
      "[@spanrail/sdk] baseUrl not specified; defaulting to http://localhost:3000. Pass baseUrl in production."
    );
  }
  const baseUrl = (config.baseUrl ?? "http://localhost:3000").replace(/\/+$/, "");
  const service = config.service.trim() || "default-agent";
  const environment = config.environment ?? "production";
  const batchSize = Math.max(1, Math.min(50, config.batchSize ?? 20));
  const maxQueueSize = Math.max(batchSize, config.maxQueueSize ?? 1000);
  const flushIntervalMs = Math.max(0, config.flushIntervalMs ?? 5000);
  const maxRetries = Math.max(0, Math.min(5, config.maxRetries ?? 3));
  const retryBaseDelayMs = Math.max(10, config.retryBaseDelayMs ?? 200);
  const requestTimeoutMs = Math.max(500, config.requestTimeoutMs ?? 10_000);
  const exitFlushTimeoutMs = Math.max(0, config.exitFlushTimeoutMs ?? 5000);
  const fetchImpl = config.fetch ?? globalThis.fetch;

  const queue: WireTracePayload[] = [];
  let droppedTotal = 0;
  let deliveryFailures = 0;
  let inFlight: TraceBatch | null = null;
  let retryBatch: TraceBatch | null = null;
  /** Set while the process ends: no request or wait may go past it. */
  let exitDeadline: number | null = null;
  let endWait: AbortController | null = null;
  const spool = config.spoolDir
    ? createTraceSpool(config.spoolDir, `${baseUrl}|${apiKey}`, generateUuid)
    : null;
  if (config.spoolDir && !spool) {
    console.warn("[@spanrail/sdk] spoolDir needs Node.js 22.3 or later; unsent traces are not saved here.");
  }
  /** Batches an earlier run could not send. They keep their keys, so the server drops repeats. */
  const restored: TraceBatch[] = spool?.load() ?? [];
  const runTrackers = new WeakMap<TraceHandle, ReturnType<typeof createInlineLoopTracker>>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let closed = false;
  let activeFlushPromise: Promise<FlushResult> | null = null;

  const exitClient: PendingClient = {
    async flushForExit() {
      exitDeadline = Date.now() + exitFlushTimeoutMs;
      endWait?.abort();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, exitFlushTimeoutMs);
      });
      // The limit stays in place until the last request gave up, also when this wait ends first.
      const sent = flush().then(() => undefined, () => undefined).finally(() => {
        exitDeadline = null;
      });
      await Promise.race([sent, limit]);
      clearTimeout(timeout);
    },
    onExit() {
      const unsent: TraceBatch[] = [];
      // A batch from an earlier run still has its file.
      for (const batch of [inFlight, retryBatch]) if (batch && !batch.settled) unsent.push(batch);
      while (queue.length > 0) unsent.push(takeBatch());
      const count = unsent.reduce((sum, batch) => sum + batch.traces.length, 0);
      if (count === 0) return;
      try {
        if (spool) {
          spool.save(unsent);
          return;
        }
      } catch {
        // Reported below.
      }
      console.warn(
        `[@spanrail/sdk] the process ended with ${count} unsent trace(s). Call shutdown() first, or set spoolDir.`
      );
    },
  };

  function hasPending(): boolean {
    return queue.length > 0 || retryBatch !== null || inFlight !== null || restored.length > 0;
  }

  /** Lets the process exit wait for this client only while it holds something. */
  function updateExitWatch(): void {
    if (config.flushOnExit === false) return;
    if (hasPending()) watchPendingClient(exitClient, { signals: config.flushOnSignals === true });
    else unwatchPendingClient(exitClient);
  }

  function takeBatch(): TraceBatch {
    const traces: WireTracePayload[] = [];
    let bytes = 32;
    while (traces.length < batchSize) {
      const next = queue[0];
      if (!next) break;
      const itemBytes = utf8ByteLength(JSON.stringify(next));
      if (traces.length > 0 && bytes + itemBytes > MAX_BATCH_BYTES) break;
      queue.shift();
      traces.push(next);
      bytes += itemBytes;
    }
    return { key: `sr_batch_${generateUuid()}`, traces };
  }

  function timeLeftMs(): number {
    return exitDeadline === null ? Infinity : Math.max(0, exitDeadline - Date.now());
  }

  function requestSignal(signal?: AbortSignal): AbortSignal | undefined {
    if (typeof AbortSignal === "undefined" || typeof AbortSignal.timeout !== "function") return signal;
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(requestTimeoutMs, timeLeftMs())));
    return signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : timeout;
  }

  function getRetryDelayMs(attempt: number, retryAfterMs: number | null): number {
    if (retryAfterMs !== null) return retryAfterMs;
    const backoff = retryBaseDelayMs * Math.pow(2, attempt);
    return backoff + Math.floor(Math.random() * Math.max(10, Math.round(backoff * 0.25)));
  }

  function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      "Content-Type": "application/json",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...(config.headers ?? {}),
      ...(extra ?? {}),
    };
  }

  async function sendBatch(batch: WireTracePayload[], idempotencyKey: string): Promise<FlushResult> {
    if (batch.length === 0) {
      return { sent: 0, failed: 0, dropped: droppedTotal, attempts: 0, idempotencyKey: null };
    }

    const body = JSON.stringify({ traces: batch });
    const headers = buildAuthHeaders({ "Idempotency-Key": idempotencyKey });

    let attempts = 0;
    let lastStatus: number | undefined;
    let lastError: string | undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      attempts = attempt + 1;
      let retryAfterMs: number | null = null;

      try {
        const response = await fetchImpl(`${baseUrl}/api/v1/traces`, {
          method: "POST",
          headers,
          body,
          signal: requestSignal(),
        });

        lastStatus = response.status;
        if (response.ok) {
          return {
            sent: batch.length,
            failed: 0,
            dropped: droppedTotal,
            attempts,
            idempotencyKey,
            status: response.status,
          };
        }

        if (response.status === 429) {
          retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
        }

        const errText = await response.text().catch(() => "");
        lastError = `HTTP ${response.status}${errText ? `: ${errText.slice(0, 200)}` : ""}`;

        if (!isRetryableStatus(response.status) || attempt === maxRetries || timeLeftMs() === 0) {
          return {
            sent: 0,
            failed: batch.length,
            dropped: droppedTotal,
            attempts,
            idempotencyKey,
            status: response.status,
            error: lastError,
          };
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (attempt === maxRetries || timeLeftMs() === 0) {
          return {
            sent: 0,
            failed: batch.length,
            dropped: droppedTotal,
            attempts,
            idempotencyKey,
            status: lastStatus,
            error: lastError,
          };
        }
      }

      // A process that starts to end cuts this wait short.
      endWait = new AbortController();
      await sleepUnlessAborted(Math.min(getRetryDelayMs(attempt, retryAfterMs), timeLeftMs()), endWait.signal);
      endWait = null;
    }

    return {
      sent: 0,
      failed: batch.length,
      dropped: droppedTotal,
      attempts,
      idempotencyKey,
      status: lastStatus,
      error: lastError ?? "Unknown flush error",
    };
  }

  async function drainQueue(): Promise<FlushResult> {
    if (!hasPending()) {
      return { sent: 0, failed: 0, dropped: droppedTotal, attempts: 0, idempotencyKey: null };
    }

    const totalResult: FlushResult = {
      sent: 0,
      failed: 0,
      dropped: droppedTotal,
      attempts: 0,
      idempotencyKey: null,
    };

    while (hasPending()) {
      const current: TraceBatch = retryBatch ?? restored.shift() ?? takeBatch();
      inFlight = current;
      retryBatch = null;
      const res = await sendBatch(current.traces, current.key);
      inFlight = null;
      totalResult.sent += res.sent;
      totalResult.failed += res.failed;
      totalResult.attempts += res.attempts;
      totalResult.idempotencyKey = res.idempotencyKey;
      totalResult.status = res.status;
      if (res.error) {
        totalResult.error = res.error;
        deliveryFailures += res.failed;
        if (res.status === undefined || isRetryableStatus(res.status)) {
          retryBatch = current;
        } else {
          droppedTotal += res.failed;
          current.settled?.();
        }
        try { config.onDeliveryError?.(res); } catch { /* Telemetry callbacks cannot interrupt delivery. */ }
        if (!config.onDeliveryError && typeof console !== "undefined") console.warn("[@spanrail/sdk] telemetry delivery failed", { status: res.status, failed: res.failed, retained: Boolean(retryBatch) });
        break;
      }
      current.settled?.();
    }

    totalResult.dropped = droppedTotal;
    return totalResult;
  }

  // Serialized flush mutex prevents concurrent races between interval timer & explicit flush()
  async function flush(): Promise<FlushResult> {
    if (activeFlushPromise) {
      return activeFlushPromise;
    }
    const promise = drainQueue().finally(() => {
      activeFlushPromise = null;
      updateExitWatch();
    });
    activeFlushPromise = promise;
    return promise;
  }

  function flushWaitUntil(waitUntil: (promise: Promise<unknown>) => void): void {
    waitUntil(flush());
  }

  if (flushIntervalMs > 0 && typeof setInterval === "function") {
    timer = setInterval(() => {
      if (hasPending() && !activeFlushPromise) {
        void flush();
      }
    }, flushIntervalMs);
    tryUnrefTimer(timer);
  }
  updateExitWatch();

  function enqueue(trace: WireTracePayload): void {
    if (closed) { droppedTotal += 1; return; }
    if (queue.length + (inFlight?.traces.length ?? 0) + (retryBatch?.traces.length ?? 0) >= maxQueueSize) {
      if (!queue.length) { droppedTotal += 1; return; }
      queue.shift();
      droppedTotal += 1;
    }
    queue.push(trace);
    updateExitWatch();
    if (queue.length >= batchSize && !activeFlushPromise) {
      void flush();
    }
  }

  function startTrace(options: StartTraceOptions): TraceHandle {
    const startClockMs = Date.now();
    const externalTraceId =
      options.externalTraceId ?? `tr_sdk_${generateUuid().replace(/-/g, "").slice(0, 16)}`;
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
      elapsedMs: () => Math.max(0, Date.now() - startClockMs),
      span(input: SpanInput): string {
        if (ended) throw new Error("Cannot add a span after its trace ended.");
        const spanId = input.id ?? generateUuid();
        const computedOffset =
          typeof input.startOffsetMs === "number"
            ? Math.max(0, Math.round(input.startOffsetMs))
            : Math.max(0, Date.now() - startClockMs - input.durationMs);

        const otelOperation =
          input.kind === "tool"
            ? "execute_tool"
            : input.kind === "llm"
              ? "chat"
              : input.kind;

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
          attributes: capAttributes({
            "gen_ai.operation.name": otelOperation,
            ...(input.checkpointId ? { "spanrail.checkpoint_id": input.checkpointId } : {}),
            ...(input.kind === "tool" ? { "gen_ai.tool.name": input.name.replace(/^tool\./, "") } : {}),
            ...(input.tokensIn ? { "gen_ai.usage.input_tokens": input.tokensIn } : {}),
            ...(input.tokensOut ? { "gen_ai.usage.output_tokens": input.tokensOut } : {}),
            ...(input.attributes ?? {}),
          }),
        });
        return spanId;
      },
      end(endOptions?: EndTraceOptions): WireTracePayload {
        if (ended) {
          throw new Error(`Trace ${externalTraceId} has already been ended.`);
        }
        ended = true;
        runTrackers.delete(handle);

        const totalLatencyMs = Math.max(
          1,
          Math.round(endOptions?.latencyMs ?? Date.now() - startClockMs),
          ...traceSpans.map((span) => span.startOffsetMs + span.durationMs)
        );
        const aggregatedTokensIn =
          endOptions?.tokensIn ?? traceSpans.reduce((sum, s) => sum + s.tokensIn, 0);
        const aggregatedTokensOut =
          endOptions?.tokensOut ?? traceSpans.reduce((sum, s) => sum + s.tokensOut, 0);
        const aggregatedCost =
          endOptions?.costMicrocents ?? traceSpans.reduce((sum, s) => sum + s.costMicrocents, 0);
        const finalStatus = endOptions?.status ?? "ok";
        const confidenceBps = endOptions?.confidenceBps ?? options.confidenceBps;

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
            "gen_ai.operation.name": "invoke_agent",
            "gen_ai.agent.name": service,
            "gen_ai.provider.name": options.provider,
            "gen_ai.request.model": options.model,
            service,
            prompt_version: options.promptVersion ?? "v15",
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
          ...(confidenceBps === undefined
            ? {}
            : { confidenceBps: Math.max(0, Math.min(10_000, Math.round(confidenceBps))) }),
          tags: Array.from(new Set([...(options.tags ?? []), ...(endOptions?.tags ?? [])])),
          startedAt: startedAtIso,
          ...(options.checkpointId ? { checkpointId: options.checkpointId } : {}),
          spans: [rootSpan, ...traceSpans],
        };

        enqueue(payload);
        return payload;
      },
    };

    return handle;
  }

  function guardTool<TArgs extends Record<string, unknown>, TResult>(
    toolName: string,
    execute: (args: TArgs) => Promise<TResult> | TResult,
    options?: InlineGuardrailOptions
  ): (args: TArgs) => Promise<TResult> {

    return async (rawArgs: TArgs): Promise<TResult> => {
      // A trace is the run boundary. Unscoped wrappers have no cross-request history.
      let tracker = options?.trace ? runTrackers.get(options.trace) : undefined;
      if (!tracker) {
        tracker = createInlineLoopTracker(options);
        if (options?.trace) runTrackers.set(options.trace, tracker);
      }
      // 1. In-process pre-execution PII redaction
      const sanitizedArgs =
        options?.redactPii !== false
          ? redactPiiDeep(rawArgs)
          : { sanitized: rawArgs, redactions: 0 };

      // 2. In-process loop abort BEFORE executing the tool
      try {
        tracker.checkAndRecord(toolName, sanitizedArgs.sanitized);
      } catch (err) {
        options?.trace?.span({
          name: `guardrail.loop_aborted:${toolName}`,
          kind: "guardrail",
          status: "blocked",
          durationMs: 1,
          checkpointId: options.checkpointId,
          attributes: {
            tool: toolName,
            reason: err instanceof Error ? err.message : "loop_aborted",
          },
        });
        throw err;
      }

      const t0 = Date.now();
      try {
        const output = await execute(sanitizedArgs.sanitized);
        const durationMs = Math.max(1, Date.now() - t0);
        options?.trace?.span({
          name: `tool.${toolName}`,
          kind: "tool",
          status: "ok",
          durationMs,
          checkpointId: options.checkpointId,
          attributes: {
            "gen_ai.tool.name": toolName,
            inline_pii_redactions: sanitizedArgs.redactions,
            args: sanitizedArgs.sanitized,
          },
        });
        return output;
      } catch (error) {
        const durationMs = Math.max(1, Date.now() - t0);
        options?.trace?.span({
          name: `tool.${toolName}`,
          kind: "tool",
          status: "error",
          durationMs,
          checkpointId: options.checkpointId,
          attributes: {
            "gen_ai.tool.name": toolName,
            error_name: error instanceof Error ? error.name : "ToolError",
          },
        });
        throw error;
      }
    };
  }

  function createGuardrailMiddleware(options?: InlineGuardrailOptions) {
    let totalSpendMicrocents = 0;

    return {
      async transformParams<TParams extends Record<string, unknown>>({
        params,
      }: {
        params: TParams;
      }): Promise<TParams> {
        if (
          typeof options?.maxSpendMicrocents === "number" &&
          totalSpendMicrocents >= options.maxSpendMicrocents
        ) {
          throw new SpanrailSpendCapError(totalSpendMicrocents, options.maxSpendMicrocents);
        }

        if (options?.redactPii === false) {
          return params;
        }
        const redacted = redactPiiDeep(params);
        if (redacted.redactions > 0) {
          options?.trace?.span({
            name: "guardrail.inline_pii_pre_llm",
            kind: "guardrail",
            status: "ok",
            durationMs: 1,
            attributes: {
              stage: "pre_llm_middleware",
              redactions: redacted.redactions,
            },
          });
        }
        return redacted.sanitized;
      },
      recordSpend(costMicrocents: number): void {
        totalSpendMicrocents += Math.max(0, Math.round(costMicrocents));
        if (
          typeof options?.maxSpendMicrocents === "number" &&
          totalSpendMicrocents > options.maxSpendMicrocents
        ) {
          throw new SpanrailSpendCapError(totalSpendMicrocents, options.maxSpendMicrocents);
        }
      },
      getTotalSpendMicrocents: () => totalSpendMicrocents,
    };
  }

  async function requestApproval(input: RequestApprovalInput) {
    const { idempotencyKey, ...fields } = input;
    const body = JSON.stringify({ ...fields, agentName: input.agentName ?? service });
    // One key for every try: the server answers a repeat with the first request.
    const headers = buildAuthHeaders({ "Idempotency-Key": idempotencyKey ?? `sr_approval_${generateUuid()}` });

    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await fetchImpl(`${baseUrl}/api/v1/hitl/checkpoints`, {
          method: "POST",
          headers,
          body,
          signal: requestSignal(),
        });
        if (response.ok) {
          return (await response.json()) as {
            checkpointId: string;
            traceId: string;
            state: string;
            pollUrl: string;
            deduplicated?: boolean;
          };
        }
        const text = await response.text().catch(() => "");
        throw new SpanrailHttpError(
          `Spanrail requestApproval failed (HTTP ${response.status}): ${text.slice(0, 200)}`,
          response.status,
          parseRetryAfterMs(response.headers.get("retry-after"))
        );
      } catch (error) {
        if (attempt >= maxRetries || !isRetryableError(error)) throw error;
        const askedToWaitMs = error instanceof SpanrailHttpError ? error.retryAfterMs : null;
        await sleepUnlessAborted(getRetryDelayMs(attempt, askedToWaitMs));
      }
    }
  }

  async function getApproval(checkpointId: string, signal?: AbortSignal): Promise<ApprovalCheckpointStatus> {
    const response = await fetchImpl(
      `${baseUrl}/api/v1/hitl/checkpoints/${encodeURIComponent(checkpointId)}`,
      {
        method: "GET",
        headers: buildAuthHeaders(),
        signal: requestSignal(signal),
      }
    );
    if (!response.ok) {
      throw new SpanrailHttpError(
        `Spanrail getApproval failed (HTTP ${response.status})`,
        response.status,
        parseRetryAfterMs(response.headers.get("retry-after"))
      );
    }
    return (await response.json()) as ApprovalCheckpointStatus;
  }

  async function awaitApproval(
    checkpointId: string,
    options?: AwaitApprovalOptions
  ): Promise<ApprovalCheckpointStatus> {
    const signal = options?.signal;
    let waitMs = Math.max(250, options?.pollIntervalMs ?? 1500);
    const maxWaitMs = Math.max(waitMs, options?.maxPollIntervalMs ?? 30_000);
    const deadline = Date.now() + Math.max(1000, options?.timeoutMs ?? 5 * 60_000);
    let lastError: unknown;

    for (;;) {
      if (signal?.aborted) throw new Error("awaitApproval aborted by caller signal.");
      let askedToWaitMs = 0;
      try {
        const status = await getApproval(checkpointId, signal);
        if (status.state !== "PENDING_APPROVAL") return status;
        lastError = undefined;
      } catch (error) {
        if (signal?.aborted) throw new Error("awaitApproval aborted by caller signal.");
        // A busy or restarting server says nothing about the decision, so keep waiting for it.
        if (!isRetryableError(error)) throw error;
        lastError = error;
        if (error instanceof SpanrailHttpError) askedToWaitMs = error.retryAfterMs ?? 0;
      }
      const leftMs = deadline - Date.now();
      if (leftMs <= 0) {
        throw new Error(
          `Timed out waiting for approval on checkpoint ${checkpointId}.`,
          lastError === undefined ? undefined : { cause: lastError }
        );
      }
      await sleepUnlessAborted(Math.min(Math.max(waitMs, askedToWaitMs), leftMs), signal);
      waitMs = Math.min(maxWaitMs, waitMs * 1.5);
    }
  }

  async function shutdown(): Promise<FlushResult> {
    // Close BEFORE draining so no new items enqueue during shutdown
    closed = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    return flush();
  }

  return {
    startTrace,
    enqueue,
    flush,
    flushWaitUntil,
    shutdown,
    pendingCount: () =>
      queue.length +
      (retryBatch?.traces.length ?? 0) +
      restored.reduce((sum, batch) => sum + batch.traces.length, 0),
    droppedCount: () => droppedTotal,
    deliveryFailureCount: () => deliveryFailures,
    guardTool,
    createGuardrailMiddleware,
    requestApproval,
    getApproval: (checkpointId) => getApproval(checkpointId),
    awaitApproval,
  };
}

/**
 * Full Vercel AI SDK 7+ lifecycle telemetry hook set with real measured durations
 * and cacheReadTokens / reasoningTokens support.
 */
export function createAISDKLifecycleObserver(
  trace: TraceHandle,
  options?: { model?: string; costEstimator?: (tokensIn: number, tokensOut: number) => number }
): AISDKLifecycleHooks {
  const modelStarts = new Map<string, { time: number; offset: number }>();
  const toolStarts = new Map<string, { startedAt: number; offset: number; name: string; input?: unknown }>();
  let stepCursor = 0;
  let hasModelLifecycle = false;
  const observedTools = new Set<string>();

  return {
    onLanguageModelCallStart(info) {
      hasModelLifecycle = true;
      const id = info?.callId ?? `lm_${stepCursor}`;
      modelStarts.set(id, { time: Date.now(), offset: trace.elapsedMs() });
    },
    onLanguageModelCallEnd(info) {
      const id = info.callId ?? `lm_${stepCursor}`;
      const startedAt = modelStarts.get(id);
      modelStarts.delete(id);
      const durationMs = startedAt ? Math.max(1, Date.now() - startedAt.time) : 1;

      const tokensIn = Math.max(0, Math.round(info.usage?.inputTokens ?? 0));
      const tokensOut = Math.max(0, Math.round(info.usage?.outputTokens ?? 0));
      const modelName = info.model ?? options?.model ?? "unknown";
      const costMicrocents = options?.costEstimator
        ? options.costEstimator(tokensIn, tokensOut)
        : defaultEstimateMicrocents(modelName, tokensIn, tokensOut);

      trace.span({
        name: `llm.call (${modelName})`,
        startOffsetMs: startedAt?.offset,
        kind: "llm",
        status: info.finishReason === "error" ? "error" : "ok",
        durationMs,
        tokensIn,
        tokensOut,
        costMicrocents,
        attributes: {
          "gen_ai.request.model": modelName,
          "gen_ai.response.finish_reasons": [info.finishReason ?? "stop"],
          ...(info.usage?.cacheReadTokens !== undefined
            ? { "gen_ai.usage.cache_read.input_tokens": info.usage.cacheReadTokens }
            : {}),
          ...(info.usage?.reasoningTokens !== undefined
            ? { "gen_ai.usage.reasoning_tokens": info.usage.reasoningTokens }
            : {}),
        },
      });
    },
    onToolExecutionStart(info) {
      observedTools.add(info.toolCallId);
      toolStarts.set(info.toolCallId, {
        startedAt: Date.now(),
        offset: trace.elapsedMs(),
        name: info.toolName,
        input: info.input,
      });
    },
    onToolExecutionEnd(info) {
      const rec = toolStarts.get(info.toolCallId);
      toolStarts.delete(info.toolCallId);
      const durationMs = rec ? Math.max(1, Date.now() - rec.startedAt) : 1;

      trace.span({
        name: `tool.${info.toolName}`,
        startOffsetMs: rec?.offset,
        kind: "tool",
        status: info.error ? "error" : "ok",
        durationMs,
        attributes: {
          "gen_ai.tool.name": info.toolName,
          "gen_ai.tool.call.id": info.toolCallId,
          ...(rec?.input !== undefined ? { input: rec.input } : {}),
        },
      });
    },
    onStepEnd(step) {
      const stepIdx = step.stepNumber ?? stepCursor;
      stepCursor += 1;
      const tokensIn = hasModelLifecycle ? 0 : Math.max(0, Math.round(step.usage?.inputTokens ?? 0));
      const tokensOut = hasModelLifecycle ? 0 : Math.max(0, Math.round(step.usage?.outputTokens ?? 0));
      const modelName = options?.model ?? "unknown";
      const stepMs = Math.max(
        1,
        Math.round(step.performance?.responseTimeMs ?? step.performance?.stepTimeMs ?? 1)
      );
      const costMicrocents = options?.costEstimator
        ? options.costEstimator(tokensIn, tokensOut)
        : defaultEstimateMicrocents(modelName, tokensIn, tokensOut);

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
          ...(step.usage?.cacheReadTokens !== undefined
            ? { "gen_ai.usage.cache_read.input_tokens": step.usage.cacheReadTokens }
            : {}),
          ...(step.usage?.reasoningTokens !== undefined
            ? { "gen_ai.usage.reasoning_tokens": step.usage.reasoningTokens }
            : {}),
        },
      });

      if (step.toolCalls && step.toolCalls.length > 0) {
        for (const tc of step.toolCalls) {
          if (tc.toolCallId && observedTools.has(tc.toolCallId)) continue;
          const toolMs =
            (tc.toolCallId ? step.performance?.toolExecutionMs?.[tc.toolCallId] : undefined) ?? 1;
          trace.span({
            parentSpanId: llmSpanId,
            name: `tool.${tc.toolName}`,
            kind: "tool",
            status: "ok",
            durationMs: Math.max(1, Math.round(toolMs)),
            attributes: {
              "gen_ai.tool.name": tc.toolName,
              tool_call_id: tc.toolCallId ?? null,
              input: tc.input ?? tc.args ?? {},
            },
          });
        }
      }
    },
    onEnd(info) {
      modelStarts.clear();
      toolStarts.clear();
      observedTools.clear();
      trace.end({
        status: info?.status ?? "ok",
        guardrailHit: info?.guardrailHit ?? null,
      });
    },
  };
}

/**
 * Backward-compatible single onStepEnd callback helper wrapping createAISDKLifecycleObserver.
 */
export function createAISDKObserver(
  trace: TraceHandle,
  options?: { model?: string; costEstimator?: (tokensIn: number, tokensOut: number) => number }
) {
  const hooks = createAISDKLifecycleObserver(trace, options);
  return hooks.onStepEnd;
}
