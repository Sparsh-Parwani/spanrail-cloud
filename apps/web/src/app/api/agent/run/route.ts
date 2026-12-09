import { revalidateTag } from "next/cache";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { runAgentRequestSchema, runHitlDemoAgent } from "@/dal/agent";
import { AuthorizationError, resolveWorkspaceContext } from "@/dal/context";
import { QuotaExceededError, SandboxWriteCapError } from "@/dal/traces";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  try {
    const ctx = await resolveWorkspaceContext();
    if (!ctx) {
      return NextResponse.json(
        { error: "Workspace session or sandbox cookie required." },
        { status: 401 }
      );
    }

    let body: unknown = {};
    try {
      const text = await request.text();
      body = text.trim().length > 0 ? JSON.parse(text) : {};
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

    const result = await runHitlDemoAgent(ctx, parsed.data);
    revalidateTag(`traces:${ctx.tenantKey}`, { expire: 0 });
    revalidateTag(`hitl:${ctx.tenantKey}`, { expire: 0 });

    return NextResponse.json(result, { status: 202 });
  } catch (error) {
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