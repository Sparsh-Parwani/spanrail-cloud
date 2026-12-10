export const SDK_VERSION = "0.2.0";
export { createAISDKLifecycleObserver, createAISDKObserver, createSpanrail } from "./client";
export {
  createInlineLoopTracker,
  hasValidCardIin,
  passesLuhn,
  redactPiiDeep,
  redactPiiString,
  SpanrailLoopAbortError,
  SpanrailSpendCapError,
} from "./guardrails";
export type {
  AISDKLifecycleHooks,
  AISDKStepLike,
  ApprovalCheckpointStatus,
  EndTraceOptions,
  FlushResult,
  InlineGuardrailOptions,
  RequestApprovalInput,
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