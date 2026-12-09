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
  flushIntervalMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  requestTimeoutMs?: number;
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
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
  confidenceBps: number;
  tags: string[];
  startedAt: string;
  spans: WireSpanPayload[];
}

export interface FlushResult {
  sent: number;
  failed: number;
  attempts: number;
  idempotencyKey: string | null;
  status?: number;
  error?: string;
}

export interface TraceHandle {
  readonly externalTraceId: string;
  readonly rootSpanId: string;
  span(input: SpanInput): string;
  end(options?: EndTraceOptions): WireTracePayload;
}

export interface SpanrailClient {
  startTrace(options: StartTraceOptions): TraceHandle;
  enqueue(trace: WireTracePayload): void;
  flush(): Promise<FlushResult>;
  shutdown(): Promise<FlushResult>;
  pendingCount(): number;
}

export interface AISDKStepLike {
  stepNumber?: number;
  finishReason?: string;
  text?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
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