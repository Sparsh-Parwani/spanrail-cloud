import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";
import { isCrawler } from "@/lib/crawlers";

const isProd = process.env.NODE_ENV === "production";

function contentSecurityPolicy(nonce: string) { return [
  "default-src 'self'",
  isProd
    ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://avatars.githubusercontent.com",
  "font-src 'self' data:",
  "connect-src 'self' https://sandbox-api.polar.sh https://api.polar.sh",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://sandbox.polar.sh https://polar.sh",
].join("; "); }

/** The pages that open in a workspace. Each of them sends a visitor without one to the demo setup. */
const WORKSPACE_PAGES = new Set(["/", "/hitl", "/evals", "/sdk", "/settings", "/billing"]);

/**
 * A first visit has neither a session nor a demo, so its page could only redirect. Going to the demo setup from here saves
 * building that page. This is a shortcut and no permission check: the pages still check for themselves.
 */
function needsDemo(request: NextRequest): boolean {
  const { headers, cookies, method, nextUrl } = request;
  if (method !== "GET" || !WORKSPACE_PAGES.has(nextUrl.pathname)) return false;
  if (headers.get("sec-fetch-dest") !== "document" && !headers.get("accept")?.includes("text/html")) return false;
  if (/prefetch|prerender/.test(headers.get("sec-purpose") ?? "")) return false;
  return !cookies.has("sr_sandbox") && !getSessionCookie(request) && !isCrawler(headers.get("user-agent"));
}

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = contentSecurityPolicy(nonce);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);
  let response = NextResponse.next({ request: { headers: requestHeaders } });
  if (needsDemo(request)) {
    const setup = new URL("/api/sandbox/bootstrap", request.nextUrl);
    setup.searchParams.set("next", request.nextUrl.pathname + request.nextUrl.search);
    response = NextResponse.redirect(setup);
    response.headers.set("Cache-Control", "no-store");
  }

  response.headers.set("Content-Security-Policy", policy);
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=()"
  );
  if (isProd) {
    response.headers.set(
      "Strict-Transport-Security",
      "max-age=63072000; includeSubDomains; preload"
    );
  }

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.svg|opengraph-image).*)",
  ],
};