export type SpanrailEnvironment = "production" | "staging" | "sandbox";
export type SpanrailProvider = "google" | "openai" | "anthropic" | "deterministic" | "custom";
export type SpanrailStatus = "ok" | "error" | "pending_approval" | "blocked" | "cached";
export type SpanrailSpanKind = "llm" | "tool" | "guardrail" | "retrieval" | "hitl";
export type SpanrailGuardrailHit =
  | "pii_redacted"
  | "loop_broken"
  | "spend_gate"
  | "semantic_cache"
  | "hitl_pause";

export interface SpanrailConfig {
  apiKey: string;
  baseUrl?: string;
  service: string;
  environment?: SpanrailEnvironment;
  batchSize?: number;
  maxQueueSize?: number;
  flushIntervalMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  requestTimeoutMs?: number;
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
  onDeliveryError?: (result: FlushResult) => void;
  /**
   * Send what is left when the Node.js process has nothing more to do. On by default. It cannot
   * help when the process is killed at once.
   */
  flushOnExit?: boolean;
  /**
   * Also send it on SIGTERM and SIGINT, then end the process. Off by default, because it adds a
   * signal handler. Leave it off if your application or a library handles these signals: call
   * `shutdown()` there instead.
   */
  flushOnSignals?: boolean;
  /** The longest the process waits for that. Default 5000. */
  exitFlushTimeoutMs?: number;
  /**
   * A private folder for traces that could not be sent before the process ended. The next client
   * with the same address and key sends them. The files hold trace content.
   */
  spoolDir?: string;
}

export interface StartTraceOptions {
  name?: string;
  externalTraceId?: string;
  promptVersion?: string;
  model: string;
  provider: SpanrailProvider;
  tags?: string[];
  confidenceBps?: number;
  startedAt?: Date | string;
  /** The approved request this trace carries out. The queue then shows how the work ended. */
  checkpointId?: string;
}

export interface SpanInput {
  id?: string;
  parentSpanId?: string | null;
  name: string;
  kind: SpanrailSpanKind;
  status?: SpanrailStatus;
  startOffsetMs?: number;
  durationMs: number;
  tokensIn?: number;
  tokensOut?: number;
  costMicrocents?: number;
  /** The approved request this span carried out. It speaks for the request instead of the trace. */
  checkpointId?: string;
  attributes?: Record<string, unknown>;
}

export interface EndTraceOptions {
  status?: SpanrailStatus;
  guardrailHit?: SpanrailGuardrailHit | null;
  confidenceBps?: number;
  latencyMs?: number;
  tokensIn?: number;
  tokensOut?: number;
  costMicrocents?: number;
  tags?: string[];
}

export interface WireSpanPayload {
  id: string;
  parentSpanId: string | null;
  name: string;
  kind: SpanrailSpanKind;
  status: SpanrailStatus;
  startOffsetMs: number;
  durationMs: number;
  tokensIn: number;
  tokensOut: number;
  costMicrocents: number;
  attributes: Record<string, unknown>;
}

export interface WireTracePayload {
  externalTraceId: string;
  serviceName: string;
  environment: SpanrailEnvironment;
  promptVersion: string;
  model: string;
  provider: SpanrailProvider;
  status: SpanrailStatus;
  guardrailHit: SpanrailGuardrailHit | null;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  costMicrocents: number;
  /** Left out when the caller gave no confidence. */
  confidenceBps?: number;
  tags: string[];
  startedAt: string;
  checkpointId?: string;
  spans: WireSpanPayload[];
}

export interface FlushResult {
  sent: number;
  failed: number;
  dropped: number;
  attempts: number;
  idempotencyKey: string | null;
  status?: number;
  error?: string;
}

export interface RequestApprovalInput {
  traceId?: string;
  externalTraceId?: string;
  agentName?: string;
  toolName: string;
  riskReason: string;
  irreversible?: boolean;
  confidenceBps?: number;
  estimatedImpactCents?: number;
  proposedPayload: Record<string, unknown>;
  callbackUrl?: string;
  callbackSecret?: string;
  ttlSeconds?: number;
  /**
   * Names this request. The same key returns the same request instead of a second one. Pass your
   * own when a restarted worker may ask again; otherwise each call gets a new one.
   */
  idempotencyKey?: string;
}

export interface AwaitApprovalOptions {
  /** The first wait between two questions. Each wait is half as long again as the one before. */
  pollIntervalMs?: number;
  /** The longest wait between two questions. Default 30000. */
  maxPollIntervalMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ApprovalCheckpointStatus {
  id: string;
  traceId: string;
  state: string;
  sourceKind: string;
  agentName: string;
  toolName: string;
  proposedPayload: Record<string, unknown>;
  editedPayload: Record<string, unknown> | null;
  decisionNote: string | null;
  decidedByLabel: string | null;
  executionResult: Record<string, unknown> | null;
  /** What your worker reported. Missing when the server is older than SDK 0.3. */
  workerStatus?: "succeeded" | "failed" | null;
  workerTraceId?: string | null;
  workerReportedAt?: string | null;
  webhookStatus: string | null;
  decidedAt: string | null;
  expiresAt: string | null;
}

export interface InlineGuardrailOptions {
  redactPii?: boolean;
  maxIdenticalToolCalls?: number;
  maxSameToolCalls?: number;
  detectPingPong?: boolean;
  maxSpendMicrocents?: number;
  trace?: TraceHandle;
  /** The approved request this tool carries out. Needs `trace`. */
  checkpointId?: string;
}

export interface TraceHandle {
  readonly externalTraceId: string;
  readonly rootSpanId: string;
  elapsedMs(): number;
  span(input: SpanInput): string;
  end(options?: EndTraceOptions): WireTracePayload;
}

export interface SpanrailClient {
  startTrace(options: StartTraceOptions): TraceHandle;
  enqueue(trace: WireTracePayload): void;
  flush(): Promise<FlushResult>;
  flushWaitUntil(waitUntil: (promise: Promise<unknown>) => void): void;
  shutdown(): Promise<FlushResult>;
  pendingCount(): number;
  droppedCount(): number;
  deliveryFailureCount(): number;
  guardTool<TArgs extends Record<string, unknown>, TResult>(
    toolName: string,
    execute: (args: TArgs) => Promise<TResult> | TResult,
    options?: InlineGuardrailOptions
  ): (args: TArgs) => Promise<TResult>;
  createGuardrailMiddleware(options?: InlineGuardrailOptions): {
    transformParams: <TParams extends Record<string, unknown>>(params: {
      params: TParams;
    }) => Promise<TParams>;
    recordSpend: (costMicrocents: number) => void;
    getTotalSpendMicrocents: () => number;
  };
  requestApproval(input: RequestApprovalInput): Promise<{
    checkpointId: string;
    traceId: string;
    state: string;
    pollUrl: string;
    /** True when this key had already made the request. */
    deduplicated?: boolean;
  }>;
  getApproval(checkpointId: string): Promise<ApprovalCheckpointStatus>;
  awaitApproval(
    checkpointId: string,
    options?: AwaitApprovalOptions
  ): Promise<ApprovalCheckpointStatus>;
}

export interface AISDKStepLike {
  stepNumber?: number;
  finishReason?: string;
  text?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    cacheReadTokens?: number;
    reasoningTokens?: number;
  };
  toolCalls?: Array<{
    toolName: string;
    toolCallId?: string;
    input?: unknown;
    args?: unknown;
  }>;
  performance?: {
    stepTimeMs?: number;
    responseTimeMs?: number;
    toolExecutionMs?: Record<string, number>;
  };
}

export interface AISDKLifecycleHooks {
  onLanguageModelCallStart: (info?: { callId?: string; model?: string }) => void;
  onLanguageModelCallEnd: (info: {
    callId?: string;
    model?: string;
    finishReason?: string;
    usage?: AISDKStepLike["usage"];
  }) => void;
  onToolExecutionStart: (info: { toolCallId: string; toolName: string; input?: unknown }) => void;
  onToolExecutionEnd: (info: {
    toolCallId: string;
    toolName: string;
    output?: unknown;
    error?: unknown;
  }) => void;
  onStepEnd: (step: AISDKStepLike) => void;
  onEnd: (info?: { status?: SpanrailStatus; guardrailHit?: SpanrailGuardrailHit | null }) => void;
}
