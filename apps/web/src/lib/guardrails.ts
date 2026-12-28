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
  confidenceBps: number | null;
  tags: string[];
  startedAt: Date;
  spans: RawSpanForGuardrails[];
}

export interface PiiDetectorCounts {
  email: number;
  ssn: number;
  card: number;
  secret: number;
  privateKey: number;
}

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const CARD_CANDIDATE_RE = /\b(?:\d[ -]*?){13,16}\b/g;
const PEM_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const SECRET_RE =
  /\b(?:Bearer\s+[A-Za-z0-9._-]{16,}|sk-(?:proj-)?[A-Za-z0-9_-]{16,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9_-]{16,}|sr_live_[A-Za-z0-9_-]{12,}|polar_(?:oat|whs)_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g;

export function passesLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 16) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function hasValidCardIin(digits: string): boolean {
  const d1 = digits[0];
  const p2 = Number(digits.slice(0, 2));
  const p3 = Number(digits.slice(0, 3));
  const p4 = Number(digits.slice(0, 4));
  if (d1 === "4" && (digits.length === 13 || digits.length === 16)) return true;
  if (digits.length === 16 && ((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720))) return true;
  if (digits.length === 15 && (p2 === 34 || p2 === 37)) return true;
  if (digits.length === 16 && (p4 === 6011 || p2 === 65 || (p3 >= 644 && p3 <= 649))) return true;
  if (digits.length === 14 && ((p3 >= 300 && p3 <= 305) || p2 === 36 || p2 === 38)) return true;
  if (digits.length === 16 && p4 >= 3528 && p4 <= 3589) return true;
  return false;
}

export function redactPiiInString(input: string): {
  text: string;
  redactions: number;
  detectors: PiiDetectorCounts;
} {
  const detectors: PiiDetectorCounts = {
    email: 0,
    ssn: 0,
    card: 0,
    secret: 0,
    privateKey: 0,
  };
  let output = input;

  output = output.replace(PEM_RE, () => {
    detectors.privateKey += 1;
    return "[REDACTED_PII:PRIVATE_KEY]";
  });
  output = output.replace(EMAIL_RE, () => {
    detectors.email += 1;
    return "[REDACTED_PII:EMAIL]";
  });
  output = output.replace(SSN_RE, () => {
    detectors.ssn += 1;
    return "[REDACTED_PII:SSN]";
  });
  output = output.replace(SECRET_RE, () => {
    detectors.secret += 1;
    return "[REDACTED_PII:SECRET]";
  });
  output = output.replace(CARD_CANDIDATE_RE, (match) => {
    const digits = match.replace(/\D/g, "");
    if (hasValidCardIin(digits) && passesLuhn(digits)) {
      detectors.card += 1;
      return "[REDACTED_PII:CARD]";
    }
    return match;
  });

  const redactions =
    detectors.email + detectors.ssn + detectors.card + detectors.secret + detectors.privateKey;
  return { text: output, redactions, detectors };
}

function mergeDetectors(target: PiiDetectorCounts, source: PiiDetectorCounts): void {
  target.email += source.email;
  target.ssn += source.ssn;
  target.card += source.card;
  target.secret += source.secret;
  target.privateKey += source.privateKey;
}

export function redactPiiInValue(
  value: unknown,
  depth = 0,
  fieldPath = ""
): {
  sanitized: unknown;
  redactionCount: number;
  redactedFields: string[];
  detectors: PiiDetectorCounts;
} {
  const detectors: PiiDetectorCounts = { email: 0, ssn: 0, card: 0, secret: 0, privateKey: 0 };

  if (depth > 8) {
    return { sanitized: "[TRUNCATED_DEPTH]", redactionCount: 0, redactedFields: [], detectors };
  }

  if (typeof value === "string") {
    const res = redactPiiInString(value);
    return {
      sanitized: res.text,
      redactionCount: res.redactions,
      redactedFields: res.redactions > 0 && fieldPath ? [fieldPath] : [],
      detectors: res.detectors,
    };
  }

  if (Array.isArray(value)) {
    let total = 0;
    const fields = new Set<string>();
    const mapped = value.map((item, idx) => {
      const res = redactPiiInValue(item, depth + 1, fieldPath ? `${fieldPath}[${idx}]` : `[${idx}]`);
      total += res.redactionCount;
      mergeDetectors(detectors, res.detectors);
      for (const f of res.redactedFields) fields.add(f);
      return res.sanitized;
    });
    return {
      sanitized: mapped,
      redactionCount: total,
      redactedFields: Array.from(fields),
      detectors,
    };
  }

  if (value && typeof value === "object") {
    let total = 0;
    const fields = new Set<string>();
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const nextPath = fieldPath ? `${fieldPath}.${k}` : k;
      const res = redactPiiInValue(v, depth + 1, nextPath);
      total += res.redactionCount;
      mergeDetectors(detectors, res.detectors);
      for (const f of res.redactedFields) fields.add(f);
      out[k] = res.sanitized;
    }
    return {
      sanitized: out,
      redactionCount: total,
      redactedFields: Array.from(fields),
      detectors,
    };
  }

  return { sanitized: value, redactionCount: 0, redactedFields: [], detectors };
}

function canonicalToolArgs(attrs: Record<string, unknown>): string {
  const candidate = attrs.input ?? attrs.args ?? attrs;
  if (!candidate || typeof candidate !== "object") return String(candidate ?? "");
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(candidate as Record<string, unknown>).sort()) {
    if (key.startsWith("_") || key === "tool_call_id" || key === "gen_ai.tool.call.id") continue;
    sorted[key] = (candidate as Record<string, unknown>)[key];
  }
  try {
    return JSON.stringify(sorted);
  } catch {
    return "";
  }
}

export function detectToolLoop(spans: readonly RawSpanForGuardrails[]): {
  detected: boolean;
  reason: string | null;
} {
  const toolSpans = spans.filter((s) => s.kind === "tool");
  if (toolSpans.length < 3) {
    return { detected: false, reason: null };
  }

  const perToolCount = new Map<string, number>();
  let identicalStreak = 1;

  for (let i = 0; i < toolSpans.length; i += 1) {
    const curr = toolSpans[i]!;
    const count = (perToolCount.get(curr.name) ?? 0) + 1;
    perToolCount.set(curr.name, count);

    if (count > 4) {
      return {
        detected: true,
        reason: `tool '${curr.name}' called ${count} times (argument-drift loop)`,
      };
    }

    if (i > 0) {
      const prev = toolSpans[i - 1]!;
      if (
        curr.name === prev.name &&
        canonicalToolArgs(curr.attributes) === canonicalToolArgs(prev.attributes)
      ) {
        identicalStreak += 1;
        if (identicalStreak >= 3) {
          return {
            detected: true,
            reason: `tool '${curr.name}' repeated ${identicalStreak} times consecutively with identical arguments`,
          };
        }
      } else {
        identicalStreak = 1;
      }
    }

    if (i >= 3) {
      const a1 = toolSpans[i - 3]!.name;
      const b1 = toolSpans[i - 2]!.name;
      const a2 = toolSpans[i - 1]!.name;
      const b2 = curr.name;
      if (a1 === a2 && b1 === b2 && a1 !== b1) {
        return {
          detected: true,
          reason: `alternating A-B-A-B tool ping-pong cycle (${a1} <-> ${b1})`,
        };
      }
    }
  }

  return { detected: false, reason: null };
}

export function applyInlineGuardrails(
  trace: RawTraceForGuardrails,
  policy: GuardrailPolicyConfig
): { trace: RawTraceForGuardrails; redactionCount: number; loopBroken: boolean; loopReason: string | null } {
  let redactionCount = 0;

  const sanitizedSpans: RawSpanForGuardrails[] = trace.spans.map((span) => {
    if (!policy.piiRedactionEnabled) {
      return span;
    }

    const nameRes = redactPiiInString(span.name);
    const attrRes = redactPiiInValue(span.attributes);
    const spanTotal = nameRes.redactions + attrRes.redactionCount;
    redactionCount += spanTotal;

    const sanitizedAttrs = (attrRes.sanitized ?? {}) as Record<string, unknown>;
    if (spanTotal > 0) {
      return {
        ...span,
        name: nameRes.text,
        attributes: {
          ...sanitizedAttrs,
          _pii_receipt: {
            total_redactions: spanTotal,
            redacted_fields: attrRes.redactedFields,
            detectors: attrRes.detectors,
          },
        },
      };
    }
    return {
      ...span,
      name: nameRes.text,
      attributes: sanitizedAttrs,
    };
  });

  const sanitizedTags = policy.piiRedactionEnabled
    ? trace.tags.map((tag) => {
        const res = redactPiiInString(tag);
        redactionCount += res.redactions;
        return res.text;
      })
    : trace.tags;

  const loopCheck = policy.loopBreakerEnabled
    ? detectToolLoop(sanitizedSpans)
    : { detected: false, reason: null };

  let status = trace.status;
  let guardrailHit = trace.guardrailHit;
  const tags = new Set(sanitizedTags);

  if (loopCheck.detected) {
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
    loopBroken: loopCheck.detected,
    loopReason: loopCheck.reason,
  };
}

export function estimateCostMicrocents(
  model: string,
  tokensIn: number,
  tokensOut: number,
  cacheReadTokens = 0
): number {
  const lower = model.toLowerCase();
  let inRate = 750;
  let outRate = 3750;

  if (lower.includes("gemini-3.8-flash") || lower.includes("flash")) {
    inRate = 750;
    outRate = 3750;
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

  const cachedIn = Math.min(Math.max(0, cacheReadTokens), Math.max(0, tokensIn));
  const uncachedIn = Math.max(0, tokensIn - cachedIn);
  const cachedRate = Math.round(inRate * 0.25);

  return Math.max(
    0,
    Math.round((uncachedIn * inRate + cachedIn * cachedRate + tokensOut * outRate) / 1000)
  );
}