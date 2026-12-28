import { revalidateTag } from "next/cache";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { runAgentRequestSchema, runHitlDemoAgent } from "@/dal/agent";
import { AuthorizationError, resolveWorkspaceContext } from "@/dal/context";
import { consumeRateLimitBucket } from "@/dal/sandbox";
import { QuotaExceededError, SandboxWriteCapError } from "@/dal/traces";
import { assertSameOriginRequest, CsrfError } from "@/lib/csrf";
import { rateLimitResponse } from "@/lib/rate-limit";

export const maxDuration = 60;
const MAX_BODY_BYTES = 64 * 1024;

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (contentLength > MAX_BODY_BYTES) {
      return NextResponse.json(
        { error: "Request body exceeds 64 KB limit.", code: "PAYLOAD_TOO_LARGE" },
        { status: 413 }
      );
    }

    const rawText = await request.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
      return NextResponse.json(
        { error: "Request body exceeds 64 KB limit.", code: "PAYLOAD_TOO_LARGE" },
        { status: 413 }
      );
    }

    const ctx = await resolveWorkspaceContext();
    if (!ctx || ctx.kind === "readonly_preview") {
      return NextResponse.json(
        { error: "Workspace session or sandbox cookie required." },
        { status: 401 }
      );
    }

    const rl = await consumeRateLimitBucket({
      key: `agent_run:${ctx.tenantKey}`,
      limit: 20,
      windowMs: 60_000,
    });
    if (!rl.allowed) {
      return rateLimitResponse({ message: "Demo agent rate limit exceeded (20/min).", resetAt: rl.resetAt });
    }

    let body: unknown = {};
    try {
      body = rawText.trim().length > 0 ? JSON.parse(rawText) : {};
    } catch {
      return NextResponse.json({ error: "Malformed JSON payload." }, { status: 400 });
    }

    const parsed = runAgentRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid agent execution parameters.",
          fieldErrors: z.flattenError(parsed.error).fieldErrors,
        },
        { status: 400 }
      );
    }

    const result = await runHitlDemoAgent(ctx, parsed.data, request.signal);
    revalidateTag(`traces:${ctx.tenantKey}`, { expire: 0 });
    revalidateTag(`hitl:${ctx.tenantKey}`, { expire: 0 });

    return NextResponse.json(result, { status: 202 });
  } catch (error) {
    if (error instanceof CsrfError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    if (error instanceof QuotaExceededError) {
      return NextResponse.json(
        { error: error.message, code: error.code, upgradePath: "/billing" },
        { status: 402 }
      );
    }
    if (error instanceof SandboxWriteCapError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: 429 }
      );
    }
    if (error instanceof AuthorizationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error("[api/agent/run POST] Failed:", error);
    return NextResponse.json({ error: "Failed to run HITL demo agent." }, { status: 500 });
  }
}