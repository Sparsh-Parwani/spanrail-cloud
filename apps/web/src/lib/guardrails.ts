export interface GuardrailPolicyConfig {
  semanticCacheEnabled: boolean;
  piiRedactionEnabled: boolean;
  loopBreakerEnabled: boolean;
  hitlSpendThresholdCents: number;
  hitlMinConfidenceBps: number;
  simFailureMode: boolean;
}

export interface RawSpanForGuardrails {
  id?: string;
  parentSpanId?: string | null;
  name: string;
  kind: "llm" | "tool" | "guardrail" | "retrieval" | "hitl";
  status: "ok" | "error" | "pending_approval" | "blocked" | "cached";
  startOffsetMs: number;
  durationMs: number;
  tokensIn: number;
  tokensOut: number;
  costMicrocents: number;
  attributes: Record<string, unknown>;
}

export interface RawTraceForGuardrails {
  externalTraceId: string;
  serviceName: string;
  environment: "production" | "staging" | "sandbox";
  promptVersion: string;
  model: string;
  provider: "google" | "openai" | "anthropic" | "deterministic" | "custom";
  status: "ok" | "error" | "pending_approval" | "blocked" | "cached";
  guardrailHit: "pii_redacted" | "loop_broken" | "spend_gate" | "semantic_cache" | "hitl_pause" | null;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  costMicrocents: number;
  confidenceBps: number;
  tags: string[];
  startedAt: Date;
  spans: RawSpanForGuardrails[];
}

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const CARD_RE = /\b(?:\d[ -]*?){13,16}\b/g;
const SECRET_RE = /\b(?:Bearer\s+[A-Za-z0-9._-]{16,}|sk-[A-Za-z0-9_-]{16,}|sr_live_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/g;

export function redactPiiInString(input: string): { text: string; redactions: number } {
  let redactions = 0;
  let output = input;

  output = output.replace(EMAIL_RE, () => {
    redactions += 1;
    return "[REDACTED_PII:EMAIL]";
  });
  output = output.replace(SSN_RE, () => {
    redactions += 1;
    return "[REDACTED_PII:SSN]";
  });
  output = output.replace(SECRET_RE, () => {
    redactions += 1;
    return "[REDACTED_PII:SECRET]";
  });
  output = output.replace(CARD_RE, (match) => {
    const digits = match.replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 16) {
      redactions += 1;
      return "[REDACTED_PII:CARD]";
    }
    return match;
  });

  return { text: output, redactions };
}

export function redactPiiInValue(
  value: unknown,
  depth = 0
): { sanitized: unknown; redactionCount: number } {
  if (depth > 8) {
    return { sanitized: "[TRUNCATED_DEPTH]", redactionCount: 0 };
  }

  if (typeof value === "string") {
    const res = redactPiiInString(value);
    return { sanitized: res.text, redactionCount: res.redactions };
  }

  if (Array.isArray(value)) {
    let total = 0;
    const mapped = value.map((item) => {
      const res = redactPiiInValue(item, depth + 1);
      total += res.redactionCount;
      return res.sanitized;
    });
    return { sanitized: mapped, redactionCount: total };
  }

  if (value && typeof value === "object") {
    let total = 0;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const res = redactPiiInValue(v, depth + 1);
      total += res.redactionCount;
      out[k] = res.sanitized;
    }
    return { sanitized: out, redactionCount: total };
  }

  return { sanitized: value, redactionCount: 0 };
}

/**
 * Returns true if > 4 consecutive identical tool spans occur (infinite loop detection).
 */
export function detectToolLoop(spans: readonly RawSpanForGuardrails[]): boolean {
  let streakName = "";
  let streakCount = 0;

  for (const span of spans) {
    if (span.kind !== "tool") {
      streakName = "";
      streakCount = 0;
      continue;
    }
    if (span.name === streakName) {
      streakCount += 1;
      if (streakCount > 4) {
        return true;
      }
    } else {
      streakName = span.name;
      streakCount = 1;
    }
  }
  return false;
}

export function applyInlineGuardrails(
  trace: RawTraceForGuardrails,
  policy: GuardrailPolicyConfig
): { trace: RawTraceForGuardrails; redactionCount: number; loopBroken: boolean } {
  let redactionCount = 0;

  const sanitizedSpans: RawSpanForGuardrails[] = trace.spans.map((span) => {
    if (!policy.piiRedactionEnabled) {
      return span;
    }
    const res = redactPiiInValue(span.attributes);
    redactionCount += res.redactionCount;
    const sanitizedAttrs = (res.sanitized ?? {}) as Record<string, unknown>;
    if (res.redactionCount > 0) {
      return {
        ...span,
        attributes: {
          ...sanitizedAttrs,
          _pii_redactions: res.redactionCount,
        },
      };
    }
    return {
      ...span,
      attributes: sanitizedAttrs,
    };
  });

  const loopBroken = policy.loopBreakerEnabled && detectToolLoop(sanitizedSpans);

  let status = trace.status;
  let guardrailHit = trace.guardrailHit;
  const tags = new Set(trace.tags);

  if (loopBroken) {
    status = "blocked";
    guardrailHit = "loop_broken";
    tags.add("loop_broken");
  } else if (redactionCount > 0) {
    if (!guardrailHit) {
      guardrailHit = "pii_redacted";
    }
    tags.add("pii_redacted");
  }

  return {
    trace: {
      ...trace,
      status,
      guardrailHit,
      tags: Array.from(tags),
      spans: sanitizedSpans,
    },
    redactionCount,
    loopBroken,
  };
}

export function estimateCostMicrocents(
  model: string,
  tokensIn: number,
  tokensOut: number
): number {
  const lower = model.toLowerCase();
  let inRate = 250;
  let outRate = 1000;

  if (lower.includes("flash")) {
    inRate = 180;
    outRate = 720;
  } else if (lower.includes("gemini-2.5-pro")) {
    inRate = 1250;
    outRate = 5000;
  } else if (lower.includes("gpt-4.1-mini")) {
    inRate = 400;
    outRate = 1600;
  } else if (lower.includes("gpt-4.1")) {
    inRate = 2000;
    outRate = 8000;
  } else if (lower.includes("claude")) {
    inRate = 3000;
    outRate = 15000;
  }

  return Math.max(0, Math.round((tokensIn * inRate + tokensOut * outRate) / 1000));
}