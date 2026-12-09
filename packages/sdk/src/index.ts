export const SDK_VERSION = "0.1.0";
export { createAISDKObserver, createSpanrail } from "./client";
export type {
  AISDKStepLike,
  EndTraceOptions,
  FlushResult,
  SpanInput,
  SpanrailClient,
  SpanrailConfig,
  SpanrailEnvironment,
  SpanrailGuardrailHit,
  SpanrailProvider,
  SpanrailSpanKind,
  SpanrailStatus,
  StartTraceOptions,
  TraceHandle,
  WireSpanPayload,
  WireTracePayload,
} from "./types";