import { after, type NextRequest, NextResponse } from "next/server";
import {
  bootstrapSandboxForIp,
  findActiveSandboxByCookie,
  SANDBOX_COOKIE_NAME,
  SANDBOX_TTL_SECONDS,
  SandboxRateLimitError,
  sweepExpiredSandboxes,
} from "@/dal/sandbox";
import { extractClientIpSafe } from "@/lib/csrf";
import { getAppBaseUrl, getTrustedOrigins } from "@/lib/env";
import { sanitizeCallbackUrl } from "@/lib/permissions";

const BOT_UA_RE =
  /bot|crawler|spider|slurp|facebookexternalhit|twitterbot|slackbot|discordbot|whatsapp|linkedinbot|embedly|quora|pinterest|bingpreview|google-inspectiontool|headless/i;

function isHttpsRequest(request: NextRequest): boolean {
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwardedProto) {
    return forwardedProto.toLowerCase() === "https";
  }
  return request.nextUrl.protocol === "https:";
}

/**
 * Strictly resolves redirects against trusted origins (NEVER trusts arbitrary x-forwarded-host).
 */
function buildTrustedRedirectUrl(request: NextRequest, nextPath: string): URL {
  const trusted = new Set(getTrustedOrigins());
  const proto = isHttpsRequest(request) ? "https" : "http";
  const host = request.headers.get("host")?.trim();

  if (host) {
    const scheme = `${proto}:${"//"}`;
    try {
      const candidate = new URL(`${scheme}${host}`);
      if (
        trusted.has(candidate.origin) ||
        (!process.env.VERCEL &&
          (candidate.hostname === "localhost" || candidate.hostname === "127.0.0.1"))
      ) {
        return new URL(nextPath, candidate.origin);
      }
    } catch {
      // Fall through to canonical getAppBaseUrl()
    }
  }

  return new URL(nextPath, getAppBaseUrl());
}

/** A person opening the demo gets a page. A script asking for data gets JSON. */
function wantsPage(request: NextRequest): boolean {
  return (
    request.headers.get("sec-fetch-dest")?.toLowerCase() === "document" ||
    (request.headers.get("accept") ?? "").includes("text/html")
  );
}

function redirectToBusyPage(request: NextRequest, params: Record<string, string>): NextResponse {
  const response = NextResponse.redirect(
    buildTrustedRedirectUrl(request, `/demo-busy?${new URLSearchParams(params)}`),
    303
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function GET(request: NextRequest) {
  // Reject cross-site <img src>, <script src>, or non-document fetches trying to mint DB rows
  const secFetchDest = request.headers.get("sec-fetch-dest")?.toLowerCase();
  if (secFetchDest && secFetchDest !== "document" && secFetchDest !== "empty") {
    return NextResponse.json({ error: "Forbidden subresource fetch." }, { status: 403 });
  }
  const secFetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (secFetchSite === "cross-site" && secFetchDest !== "document") {
    return NextResponse.json({ error: "Cross-site bootstrap blocked." }, { status: 403 });
  }

  const nextPath = sanitizeCallbackUrl(request.nextUrl.searchParams.get("next"), "/");
  const redirectTarget = buildTrustedRedirectUrl(request, nextPath);

  // Never allocate DB rows for crawlers / link unfurlers
  const ua = request.headers.get("user-agent") ?? "";
  if (BOT_UA_RE.test(ua) && !ua.includes("HeadlessChrome")) {
    return NextResponse.redirect(redirectTarget);
  }

  const existingCookie = request.cookies.get(SANDBOX_COOKIE_NAME)?.value;
  const existingSandbox = await findActiveSandboxByCookie(existingCookie);
  if (existingSandbox) {
    return NextResponse.redirect(redirectTarget);
  }

  try {
    const { ip, isTrustedLocalLoopback } = extractClientIpSafe(request);
    const { cookieValue } = await bootstrapSandboxForIp(ip, isTrustedLocalLoopback);

    if (Math.random() < 0.05) {
      after(async () => {
        try {
          await sweepExpiredSandboxes();
        } catch (err) {
          console.warn("[sandbox] Lazy TTL sweep failed:", err);
        }
      });
    }

    const response = NextResponse.redirect(redirectTarget);
    response.cookies.set(SANDBOX_COOKIE_NAME, cookieValue, {
      httpOnly: true,
      sameSite: "lax",
      secure: isHttpsRequest(request),
      path: "/",
      maxAge: SANDBOX_TTL_SECONDS,
    });
    return response;
  } catch (error) {
    if (error instanceof SandboxRateLimitError) {
      if (wantsPage(request)) {
        const until = String(Math.ceil(error.resetAt.getTime() / 1000));
        return redirectToBusyPage(request, { until, next: nextPath });
      }
      const retryAfterSeconds = Math.max(1, Math.ceil((error.resetAt.getTime() - Date.now()) / 1000));
      return NextResponse.json(
        {
          error: error.message,
          code: "SANDBOX_RATE_LIMITED",
          resetAt: error.resetAt.toISOString(),
        },
        { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } }
      );
    }

    console.error("[sandbox] Bootstrap failed:", error);
    if (wantsPage(request)) return redirectToBusyPage(request, { reason: "error", next: nextPath });
    return NextResponse.json(
      { error: "Unable to provision isolated sandbox workspace." },
      { status: 500 }
    );
  }
}