import "server-only";
import type { NextRequest } from "next/server";
import { getTrustedOrigins } from "@/lib/env";

export class CsrfError extends Error {
  readonly status = 403;
  readonly code = "CSRF_FORBIDDEN";
  constructor(message = "Cross-origin mutating request rejected.") {
    super(message);
    this.name = "CsrfError";
  }
}

/**
 * Verifies same-origin for cookie-authenticated mutating POST routes.
 */
export function assertSameOriginRequest(request: NextRequest): void {
  const secFetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (
    secFetchSite &&
    secFetchSite !== "same-origin" &&
    secFetchSite !== "same-site" &&
    secFetchSite !== "none"
  ) {
    throw new CsrfError();
  }

  const originHeader = request.headers.get("origin");
  if (!originHeader) {
    // Non-browser API clients (e.g., Playwright ctx.request or curl) omit Origin;
    // real browsers ALWAYS send Origin on cross-origin POSTs.
    return;
  }

  let parsedOrigin: string;
  try {
    parsedOrigin = new URL(originHeader).origin;
  } catch {
    throw new CsrfError("Malformed Origin header.");
  }

  const trusted = new Set(getTrustedOrigins());
  const host = request.headers.get("host")?.trim();
  if (host && !process.env.VERCEL) {
    trusted.add(`http://${host}`);
    trusted.add(`https://${host}`);
  }

  if (!trusted.has(parsedOrigin)) {
    throw new CsrfError();
  }
}

/**
 * Extracts client IP safely without trusting client-spoofed leftmost X-Forwarded-For entries.
 */
export function extractClientIpSafe(request: NextRequest): {
  ip: string;
  isTrustedLocalLoopback: boolean;
} {
  const vercelForwarded = request.headers.get("x-vercel-forwarded-for");
  if (vercelForwarded) {
    const first = vercelForwarded.split(",")[0]?.trim();
    if (first) {
      return { ip: first, isTrustedLocalLoopback: false };
    }
  }

  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) {
    return { ip: cfIp, isTrustedLocalLoopback: false };
  }

  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    const rightmost = parts[parts.length - 1];
    if (rightmost) {
      return { ip: rightmost, isTrustedLocalLoopback: false };
    }
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) {
    const loopback =
      !process.env.VERCEL &&
      (realIp === "127.0.0.1" || realIp === "::1" || realIp === "::ffff:127.0.0.1");
    return { ip: realIp, isTrustedLocalLoopback: loopback };
  }

  return {
    ip: "127.0.0.1",
    isTrustedLocalLoopback: !process.env.VERCEL,
  };
}