export class SpanrailLoopAbortError extends Error {
  readonly code = "SPANRAIL_LOOP_ABORTED";
  readonly toolName: string;
  readonly reason: string;

  constructor(toolName: string, reason: string) {
    super(`Spanrail inline loop breaker aborted '${toolName}': ${reason}`);
    this.name = "SpanrailLoopAbortError";
    this.toolName = toolName;
    this.reason = reason;
  }
}

export class SpanrailSpendCapError extends Error {
  readonly code = "SPANRAIL_SPEND_CAP_EXCEEDED";
  readonly spentMicrocents: number;
  readonly limitMicrocents: number;

  constructor(spentMicrocents: number, limitMicrocents: number) {
    super(
      `Spanrail inline spend cap exceeded (${spentMicrocents} > ${limitMicrocents} microcents).`
    );
    this.name = "SpanrailSpendCapError";
    this.spentMicrocents = spentMicrocents;
    this.limitMicrocents = limitMicrocents;
  }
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

export function redactPiiString(input: string): { text: string; redactions: number } {
  let redactions = 0;
  let out = input;

  out = out.replace(PEM_RE, () => {
    redactions += 1;
    return "[REDACTED_PII:PRIVATE_KEY]";
  });
  out = out.replace(EMAIL_RE, () => {
    redactions += 1;
    return "[REDACTED_PII:EMAIL]";
  });
  out = out.replace(SSN_RE, () => {
    redactions += 1;
    return "[REDACTED_PII:SSN]";
  });
  out = out.replace(SECRET_RE, () => {
    redactions += 1;
    return "[REDACTED_PII:SECRET]";
  });
  out = out.replace(CARD_CANDIDATE_RE, (match) => {
    const digits = match.replace(/\D/g, "");
    if (hasValidCardIin(digits) && passesLuhn(digits)) {
      redactions += 1;
      return "[REDACTED_PII:CARD]";
    }
    return match;
  });

  return { text: out, redactions };
}

export function redactPiiDeep<T>(value: T, depth = 0): { sanitized: T; redactions: number } {
  if (depth > 8) return { sanitized: value, redactions: 0 };
  if (typeof value === "string") {
    const res = redactPiiString(value);
    return { sanitized: res.text as unknown as T, redactions: res.redactions };
  }
  if (Array.isArray(value)) {
    let total = 0;
    const mapped = value.map((item) => {
      const res = redactPiiDeep(item, depth + 1);
      total += res.redactions;
      return res.sanitized;
    });
    return { sanitized: mapped as unknown as T, redactions: total };
  }
  if (value && typeof value === "object") {
    let total = 0;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const res = redactPiiDeep(v, depth + 1);
      total += res.redactions;
      out[k] = res.sanitized;
    }
    return { sanitized: out as T, redactions: total };
  }
  return { sanitized: value, redactions: 0 };
}

function stableArgsSignature(args: unknown): string {
  try {
    if (!args || typeof args !== "object") return String(args ?? "");
    const keys = Object.keys(args as Record<string, unknown>).sort();
    const sorted: Record<string, unknown> = {};
    for (const k of keys) {
      sorted[k] = (args as Record<string, unknown>)[k];
    }
    return JSON.stringify(sorted);
  } catch {
    return "";
  }
}

export function createInlineLoopTracker(options?: {
  maxIdenticalToolCalls?: number;
  maxSameToolCalls?: number;
  detectPingPong?: boolean;
}) {
  const maxIdentical = Math.max(2, options?.maxIdenticalToolCalls ?? 3);
  const maxSameTool = Math.max(3, options?.maxSameToolCalls ?? 4);
  const detectPingPong = options?.detectPingPong !== false;

  const history: Array<{ name: string; sig: string }> = [];
  const toolCounts = new Map<string, number>();

  return {
    checkAndRecord(toolName: string, args: unknown): void {
      const sig = stableArgsSignature(args);
      history.push({ name: toolName, sig });
      const totalForTool = (toolCounts.get(toolName) ?? 0) + 1;
      toolCounts.set(toolName, totalForTool);

      let identicalStreak = 1;
      for (let i = history.length - 2; i >= 0; i -= 1) {
        const prev = history[i];
        if (prev && prev.name === toolName && prev.sig === sig) {
          identicalStreak += 1;
        } else {
          break;
        }
      }
      if (identicalStreak >= maxIdentical) {
        throw new SpanrailLoopAbortError(
          toolName,
          `${identicalStreak} consecutive identical calls detected`
        );
      }

      if (totalForTool > maxSameTool) {
        throw new SpanrailLoopAbortError(
          toolName,
          `tool invoked ${totalForTool} times (limit ${maxSameTool})`
        );
      }

      if (detectPingPong && history.length >= 4) {
        const n = history.length;
        const a1 = history[n - 4]!.name;
        const b1 = history[n - 3]!.name;
        const a2 = history[n - 2]!.name;
        const b2 = history[n - 1]!.name;
        if (a1 === a2 && b1 === b2 && a1 !== b1) {
          throw new SpanrailLoopAbortError(
            toolName,
            `alternating A-B-A-B ping-pong cycle (${a1} <-> ${b1})`
          );
        }
      }
    },
    reset(): void {
      history.length = 0;
      toolCounts.clear();
    },
  };
}