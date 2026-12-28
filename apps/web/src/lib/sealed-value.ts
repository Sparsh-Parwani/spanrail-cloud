import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Encrypts single column values with AES-256-GCM. A value is tied to its purpose, workspace and
 * row: moved anywhere else, or changed by one bit, it does not open.
 *
 * SECRET_ENCRYPTION_KEYS holds "version:base64key" entries separated by commas. The first one
 * seals new values and the others only open older ones, so a key can be replaced step by step.
 */
const PREFIX = "sealed.v1.";
const KEY_ENTRY = /^([A-Za-z0-9_-]{1,16}):([A-Za-z0-9+/_-]{43}=?)$/;

export interface SealContext {
  purpose: "workspace-signing" | "request-signing";
  tenantKey: string;
  rowId: string;
}

/** Never carries a value, a key or a piece of either. */
export class SealedValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SealedValueError";
  }
}

export function getTenantKey(row: { orgId: string | null; sandboxId: string | null }): string {
  return row.orgId ? `org:${row.orgId}` : `sandbox:${row.sandboxId}`;
}

let cached: { raw: string; current: string; keys: Map<string, Buffer> } | null = null;

/** Reads the key setting. Throws when it is missing or malformed; the server calls it at start. */
export function getEncryptionKeys(): { current: string; keys: Map<string, Buffer> } {
  const raw = process.env.SECRET_ENCRYPTION_KEYS?.trim() ?? "";
  if (cached?.raw === raw) return cached;
  if (!raw) {
    throw new SealedValueError("SECRET_ENCRYPTION_KEYS is not set. See .env.example for its form.");
  }
  const keys = new Map<string, Buffer>();
  for (const entry of raw.split(",")) {
    const match = KEY_ENTRY.exec(entry.trim());
    const key = match ? Buffer.from(match[2]!, "base64") : null;
    if (!match || key?.length !== 32 || keys.has(match[1]!)) {
      throw new SealedValueError(
        "SECRET_ENCRYPTION_KEYS must hold entries like 1:<32 random bytes in base64>, each with its own version."
      );
    }
    keys.set(match[1]!, key);
  }
  cached = { raw, current: keys.keys().next().value!, keys };
  return cached;
}

function getBinding(context: SealContext): Buffer {
  return Buffer.from(JSON.stringify([context.purpose, context.tenantKey, context.rowId]), "utf8");
}

export function sealValue(value: string, context: SealContext): string {
  const { current, keys } = getEncryptionKeys();
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.get(current)!, nonce);
  cipher.setAAD(getBinding(context));
  const sealed = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const parts = [nonce, cipher.getAuthTag(), sealed].map((part) => part.toString("base64url"));
  return `${PREFIX}${current}.${parts.join(".")}`;
}

/** True for a value that the backfill still has to seal, or to seal again with the current key. */
export function needsSealing(stored: string): boolean {
  return !stored.startsWith(`${PREFIX}${getEncryptionKeys().current}.`);
}

/**
 * Opens a stored value. Rows from before sealing are read as they are, until
 * SECRET_ENCRYPTION_STRICT is "true".
 */
export function openValue(stored: string, context: SealContext): string {
  if (!stored.startsWith(PREFIX)) {
    if (process.env.SECRET_ENCRYPTION_STRICT === "true") {
      throw new SealedValueError("A stored value is not sealed. Run the backfill first.");
    }
    return stored;
  }
  const [version, nonce, tag, sealed, ...rest] = stored.slice(PREFIX.length).split(".");
  const key = getEncryptionKeys().keys.get(version ?? "");
  if (!key) throw new SealedValueError("A stored value was sealed with a key that is not configured.");
  try {
    if (!nonce || !tag || !sealed || rest.length > 0) throw new Error("form");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"), { authTagLength: 16 });
    decipher.setAAD(getBinding(context));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(sealed, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new SealedValueError("A stored value does not belong to this row or was changed.");
  }
}
