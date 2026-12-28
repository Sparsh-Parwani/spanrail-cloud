import { NextResponse } from "next/server";

/** Thrown for a caller that is known but asks too often. The caller may try again later. */
export class RateLimitError extends Error {
  readonly status = 429;
  readonly code = "RATE_LIMITED";
  readonly resetAt: Date;

  constructor(message: string, resetAt: Date) {
    super(message);
    this.name = "RateLimitError";
    this.resetAt = resetAt;
  }
}

/** A 429 that says when to try again, in the standard header and in the body. */
export function rateLimitResponse(limit: { message: string; resetAt: Date }): NextResponse {
  const retryAfterSeconds = Math.max(1, Math.ceil((limit.resetAt.getTime() - Date.now()) / 1000));
  return NextResponse.json(
    { error: limit.message, code: "RATE_LIMITED", retryAfterSeconds },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } }
  );
}
