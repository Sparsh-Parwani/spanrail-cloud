export interface VerifyHitlWebhookInput {
  rawBody: string;
  signatureHeader: string | null | undefined;
  secret: string;
  toleranceSec?: number;
  nowSec?: number;
}

export interface VerifyHitlWebhookResult {
  valid: boolean;
  reason?: string;
  timestampSec?: number;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);
  const msgData = encoder.encode(message);

  const cryptoKey = await globalThis.crypto.subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await globalThis.crypto.subtle.sign("HMAC", cryptoKey, msgData);
  const bytes = new Uint8Array(sigBuf);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Verifies X-Spanrail-Signature ("t=<unixSec>,v1=<hmacSha256Hex>") on inbound HITL webhook callbacks.
 */
export async function verifyHitlWebhookSignature(
  input: VerifyHitlWebhookInput
): Promise<VerifyHitlWebhookResult> {
  const secret = input.secret?.trim() ?? "";
  if (secret.length < 16) {
    return { valid: false, reason: "invalid_secret" };
  }
  if (!input.signatureHeader || typeof input.signatureHeader !== "string") {
    return { valid: false, reason: "missing_signature_header" };
  }

  let timestampStr: string | null = null;
  let signatureHex: string | null = null;

  for (const part of input.signatureHeader.split(",")) {
    const [k, v] = part.trim().split("=");
    if (k === "t" && v) timestampStr = v;
    if (k === "v1" && v) signatureHex = v.toLowerCase();
  }

  if (!timestampStr || !signatureHex || !/^[a-f0-9]{64}$/.test(signatureHex)) {
    return { valid: false, reason: "malformed_signature_header" };
  }

  const timestampSec = Number.parseInt(timestampStr, 10);
  if (!Number.isFinite(timestampSec) || timestampSec <= 0) {
    return { valid: false, reason: "invalid_timestamp" };
  }

  const toleranceSec = input.toleranceSec ?? 300;
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestampSec) > toleranceSec) {
    return { valid: false, reason: "timestamp_outside_tolerance", timestampSec };
  }

  const expectedHex = await computeHmacSha256Hex(
    secret,
    `${timestampSec}.${input.rawBody}`
  );
  if (!constantTimeEqualHex(signatureHex, expectedHex)) {
    return { valid: false, reason: "signature_mismatch", timestampSec };
  }

  return { valid: true, timestampSec };
}