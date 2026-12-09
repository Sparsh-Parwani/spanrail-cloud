import { after, type NextRequest, NextResponse } from "next/server";
import {
  bootstrapSandboxForIp,
  findActiveSandboxByCookie,
  SANDBOX_COOKIE_NAME,
  SANDBOX_TTL_SECONDS,
  SandboxRateLimitError,
  sweepExpiredSandboxes,
} from "@/dal/sandbox";
import { sanitizeCallbackUrl } from "@/lib/permissions";

function extractClientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  return realIp || "127.0.0.1";
}

function isHttpsRequest(request: NextRequest): boolean {
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwardedProto) {
    return forwardedProto.toLowerCase() === "https";
  }
  return request.nextUrl.protocol === "https:";
}

function buildSameHostRedirect(request: NextRequest, nextPath: string): URL {
  const proto = isHttpsRequest(request) ? "https" : "http";
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim();
  if (host) {
    const scheme = `${proto}:${"//"}`;
    return new URL(nextPath, `${scheme}${host}`);
  }
  return new URL(nextPath, request.nextUrl.origin);
}

export async function GET(request: NextRequest) {
  const nextPath = sanitizeCallbackUrl(request.nextUrl.searchParams.get("next"), "/");
  const redirectTarget = buildSameHostRedirect(request, nextPath);

  const existingCookie = request.cookies.get(SANDBOX_COOKIE_NAME)?.value;
  const existingSandbox = await findActiveSandboxByCookie(existingCookie);
  if (existingSandbox) {
    return NextResponse.redirect(redirectTarget);
  }

  try {
    const { cookieValue } = await bootstrapSandboxForIp(extractClientIp(request));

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
      return NextResponse.json(
        {
          error: error.message,
          code: "SANDBOX_RATE_LIMITED",
          resetAt: error.resetAt.toISOString(),
        },
        { status: 429 }
      );
    }

    console.error("[sandbox] Bootstrap failed:", error);
    return NextResponse.json(
      { error: "Unable to provision isolated sandbox workspace." },
      { status: 500 }
    );
  }
}