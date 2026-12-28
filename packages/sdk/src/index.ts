export const SDK_VERSION = "0.3.0";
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
export { SpanrailHttpError } from "./http";
export {
  verifyHitlWebhookSignature,
  type VerifyHitlWebhookInput,
  type VerifyHitlWebhookResult,
} from "./webhook";
export type {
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