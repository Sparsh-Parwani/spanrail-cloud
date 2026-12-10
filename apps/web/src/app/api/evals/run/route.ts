import { revalidateTag } from "next/cache";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { assertCapability, AuthorizationError, resolveWorkspaceContext } from "@/dal/context";
import { executePromptDiffEval, runEvalRequestSchema } from "@/dal/evals";
import { consumeRateLimitBucket } from "@/dal/sandbox";
import { SandboxWriteCapError } from "@/dal/traces";
import { assertSameOriginRequest, CsrfError } from "@/lib/csrf";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  let ctx;
  try {
    assertSameOriginRequest(request);
    ctx = await resolveWorkspaceContext();
    if (!ctx || ctx.kind === "readonly_preview") {
      return NextResponse.json({ error: "Workspace context required." }, { status: 401 });
    }
    assertCapability(ctx, "eval:run");

    const rl = await consumeRateLimitBucket({
      key: `eval_run:${ctx.tenantKey}`,
      limit: 10,
      windowMs: 60_000,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Evaluation rate limit exceeded (10/min).", code: "RATE_LIMITED" },
        { status: 429 }
      );
    }
  } catch (error) {
    if (error instanceof CsrfError || error instanceof AuthorizationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Malformed JSON body." }, { status: 400 });
  }

  const parsed = runEvalRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid evaluation payload.",
        fieldErrors: z.flattenError(parsed.error).fieldErrors,
      },
      { status: 400 }
    );
  }

  const activeCtx = ctx;
  const input = parsed.data;
  const abortSignal = request.signal;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const safeClose = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Ignore double-close
        }
      };

      abortSignal.addEventListener("abort", safeClose, { once: true });

      const emit = (payload: Record<string, unknown>) => {
        if (closed || abortSignal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
        } catch {
          closed = true;
        }
      };

      try {
        const saved = await executePromptDiffEval(activeCtx, input, emit, abortSignal);
        if (saved && !abortSignal.aborted) {
          revalidateTag(`evals:${activeCtx.tenantKey}`, { expire: 0 });
        }
      } catch (error) {
        if (abortSignal.aborted) return;
        if (error instanceof SandboxWriteCapError || error instanceof AuthorizationError) {
          emit({ type: "error", code: error.code, error: error.message });
        } else {
          console.error("[api/evals/run POST] Failed:", error);
          emit({ type: "error", error: "Evaluation run failed unexpectedly." });
        }
      } finally {
        safeClose();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}