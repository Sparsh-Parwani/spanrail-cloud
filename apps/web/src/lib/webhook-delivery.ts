import "server-only";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { hitlCheckpoints } from "@/db/schema";
import { getBetterAuthSecret } from "@/lib/env";

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // Cloud metadata link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (net.isIPv4(clean)) {
    return isPrivateOrReservedIpv4(clean);
  }
  if (net.isIPv6(clean)) {
    if (clean === "::1" || clean === "::") return true;
    if (clean.startsWith("fc") || clean.startsWith("fd") || clean.startsWith("fe80:")) return true;
    if (clean.startsWith("::ffff:")) {
      return isPrivateOrReservedIpv4(clean.slice(7));
    }
    return false;
  }
  return true;
}

/**
 * Validates that a registered HITL webhook callbackUrl is public HTTPS and resolves solely to public IPs (blocks SSRF).
 */
export async function validateSafeCallbackUrl(rawUrl: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "callbackUrl must be a valid URL." };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, error: "callbackUrl must use https." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "callbackUrl cannot embed credentials." };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === "localhost" ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".localhost")
  ) {
    return { ok: false, error: "Local or internal callback hosts are forbidden." };
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      return { ok: false, error: "Private or reserved IP callback targets are forbidden." };
    }
    return { ok: true, url: parsed.toString() };
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    if (records.length === 0) {
      return { ok: false, error: "callbackUrl hostname could not be resolved." };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return { ok: false, error: "callbackUrl resolved to a private or reserved IP address." };
      }
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: "Failed to resolve callbackUrl DNS." };
  }
}

export async function deliverSignedHitlWebhook(params: {
  checkpointId: string;
  callbackUrl: string;
  payload: Record<string, unknown>;
}): Promise<{ delivered: boolean }> {
  const check = await validateSafeCallbackUrl(params.callbackUrl);
  if (!check.ok) {
    await db
      .update(hitlCheckpoints)
      .set({ webhookStatus: "blocked_ssrf", updatedAt: new Date() })
      .where(eq(hitlCheckpoints.id, params.checkpointId));
    return { delivered: false };
  }

  const body = JSON.stringify(params.payload);
  const timestampSec = Math.floor(Date.now() / 1000);
  const signature = crypto
    .createHmac("sha256", getBetterAuthSecret())
    .update(`${timestampSec}.${body}`)
    .digest("hex");

  let delivered = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(check.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Spanrail-Timestamp": String(timestampSec),
          "X-Spanrail-Signature": `t=${timestampSec},v1=${signature}`,
        },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(6_000),
      });
      if (res.ok) {
        delivered = true;
        break;
      }
    } catch {
      // Retry once after short delay
    }
    if (attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  await db
    .update(hitlCheckpoints)
    .set({
      webhookStatus: delivered ? "delivered" : "failed",
      updatedAt: new Date(),
    })
    .where(eq(hitlCheckpoints.id, params.checkpointId));

  return { delivered };
}