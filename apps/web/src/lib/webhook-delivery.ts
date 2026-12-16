import "server-only";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import https from "node:https";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { hitlCheckpoints } from "@/db/schema";

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (!Number.isFinite(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums as [number, number, number, number];
}

export function isPrivateOrReservedIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return true;
  const [a, b, c] = octets;

  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / Cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol 192.0.0.0/24 & TEST-NET-1 192.0.2.0/24
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast 192.88.99.0/24
  if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3 203.0.113.0/24
  if (a >= 224) return true; // Multicast 224.0.0.0/4 & Reserved 240.0.0.0/4
  return false;
}

/**
 * Parses any valid IPv6 literal (including :: compression and embedded IPv4 dotted-quads)
 * into 8 canonical 16-bit hextets.
 */
export function parseIpv6ToHextets(rawIp: string): Uint16Array | null {
  let clean = rawIp.trim().replace(/^\[|\]$/g, "").toLowerCase();
  const zoneIdx = clean.indexOf("%");
  if (zoneIdx !== -1) {
    clean = clean.slice(0, zoneIdx);
  }
  if (!clean.includes(":")) return null;

  // Handle embedded IPv4 dotted-quad in last segment (e.g., ::ffff:169.254.169.254, 64:ff9b::169.254.169.254, ::127.0.0.1)
  const lastColon = clean.lastIndexOf(":");
  const tail = clean.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = parseIpv4Octets(tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    clean = `${clean.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = clean.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (side.length === 0) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      out.push(Number.parseInt(tok, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 2) {
    const left = parseSide(doubleColonParts[0]!);
    const right = parseSide(doubleColonParts[1]!);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    const hextets = new Uint16Array(8);
    let idx = 0;
    for (const v of left) hextets[idx++] = v;
    for (let i = 0; i < missing; i += 1) hextets[idx++] = 0;
    for (const v of right) hextets[idx++] = v;
    return hextets;
  }

  const full = parseSide(clean);
  if (!full || full.length !== 8) return null;
  return new Uint16Array(full);
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIPv4(clean)) {
    return isPrivateOrReservedIpv4(clean);
  }

  const h = parseIpv6ToHextets(clean);
  if (!h) return true;

  const h0 = h[0]!;
  const h1 = h[1]!;
  const h2 = h[2]!;
  const h3 = h[3]!;
  const h4 = h[4]!;
  const h5 = h[5]!;
  const h6 = h[6]!;
  const h7 = h[7]!;

  // 1. ::/96 (covers unspecified ::, loopback ::1, 0:0:0:0:0:0:0:1, and IPv4-compatible ::x.x.x.x)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return true;
  }

  // 2. IPv4-mapped ::ffff:0:0/96 -> delegate embedded IPv4 to isPrivateOrReservedIpv4
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    const a = (h6 >> 8) & 0xff;
    const b = h6 & 0xff;
    const c = (h7 >> 8) & 0xff;
    const d = h7 & 0xff;
    return isPrivateOrReservedIpv4(`${a}.${b}.${c}.${d}`);
  }

  // 3. NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (h0 === 0x0064 && h1 === 0xff9b) {
    return true;
  }

  // 4. Unique Local fc00::/7 (fc00..fdff)
  if ((h0 & 0xfe00) === 0xfc00) {
    return true;
  }

  // 5. Link-Local fe80::/10 (fe80..febf, including fe90::1, fea0::1, febf::1)
  if ((h0 & 0xffc0) === 0xfe80) {
    return true;
  }

  // 6. Site-Local deprecated fec0::/10 (fec0..feff)
  if ((h0 & 0xffc0) === 0xfec0) {
    return true;
  }

  // 7. Multicast ff00::/8 (ff00..ffff)
  if ((h0 & 0xff00) === 0xff00) {
    return true;
  }

  // 8. Documentation 2001:db8::/32 & Teredo 2001:0000::/32 & 6to4 2002::/16
  if (h0 === 0x2001 && (h1 === 0x0db8 || h1 === 0x0000)) {
    return true;
  }
  if (h0 === 0x2002) {
    return true;
  }

  return false;
}

export async function validateSafeCallbackUrl(
  rawUrl: string
): Promise<{ ok: true; url: string; address: string; family: number } | { ok: false; error: string }> {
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

  const rawHostname = parsed.hostname.toLowerCase();
  const unbracketed = rawHostname.replace(/^\[|\]$/g, "");

  if (
    unbracketed === "localhost" ||
    unbracketed.endsWith(".local") ||
    unbracketed.endsWith(".internal") ||
    unbracketed.endsWith(".localhost")
  ) {
    return { ok: false, error: "Local or internal callback hosts are forbidden." };
  }

  // Direct IPv4 or IPv6 literal check (after stripping URL brackets)
  if (
    rawHostname.startsWith("[") ||
    net.isIP(unbracketed) !== 0 ||
    parseIpv6ToHextets(unbracketed) !== null
  ) {
    if (isPrivateOrReservedIp(unbracketed)) {
      return { ok: false, error: "Private or reserved IP callback targets are forbidden." };
    }
    return { ok: true, url: parsed.toString(), address: unbracketed, family: net.isIP(unbracketed) };
  }

  try {
    const records = await dns.lookup(unbracketed, { all: true });
    if (records.length === 0) {
      return { ok: false, error: "callbackUrl hostname could not be resolved." };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return { ok: false, error: "callbackUrl resolved to a private or reserved IP address." };
      }
    }
    return { ok: true, url: parsed.toString(), address: records[0]!.address, family: records[0]!.family };
  } catch {
    return { ok: false, error: "Failed to resolve callbackUrl DNS." };
  }
}

export async function postValidatedWebhook(
  target: { url: string; address: string; family: number },
  body: string, headers: Record<string, string>
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    // URL retains the original host for Host/SNI/certificate validation. The
    // socket's lookup is pinned to the address checked above, with no DNS retry.
    const request = https.request(target.url, {
      method: "POST", headers, agent: false, family: target.family,
      lookup: (_hostname, _options, callback) => callback(null, target.address, target.family),
      signal: AbortSignal.timeout(6_000),
    }, (response) => {
      response.resume();
      resolve((response.statusCode ?? 0) >= 200 && (response.statusCode ?? 0) < 300);
    });
    request.on("error", reject);
    request.end(body);
  });
}

export async function deliverSignedHitlWebhook(params: {
  checkpointId: string;
  callbackUrl: string;
  signingSecret: string;
  payload: Record<string, unknown>;
}): Promise<{ delivered: boolean }> {
  const secret = params.signingSecret?.trim() ?? "";
  if (secret.length < 16) {
    await db
      .update(hitlCheckpoints)
      .set({ webhookStatus: "missing_secret", updatedAt: new Date() })
      .where(eq(hitlCheckpoints.id, params.checkpointId));
    return { delivered: false };
  }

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
    .createHmac("sha256", secret)
    .update(`${timestampSec}.${body}`)
    .digest("hex");

  let delivered = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const ok = await postValidatedWebhook(check, body, {
          "Content-Type": "application/json",
          "X-Spanrail-Timestamp": String(timestampSec),
          "X-Spanrail-Signature": `t=${timestampSec},v1=${signature}`,
      });
      if (ok) {
        delivered = true;
        break;
      }
    } catch {
      // Retry once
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
