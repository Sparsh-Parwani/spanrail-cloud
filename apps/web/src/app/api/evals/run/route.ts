import { revalidateTag } from "next/cache";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { assertCapability, AuthorizationError, resolveWorkspaceContext } from "@/dal/context";
import { executePromptDiffEval, runEvalRequestSchema } from "@/dal/evals";
import { SandboxWriteCapError } from "@/dal/traces";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  let ctx;
  try {
    ctx = await resolveWorkspaceContext();
    if (!ctx) {
      return NextResponse.json({ error: "Workspace context required." }, { status: 401 });
    }
    assertCapability(ctx, "eval:run");
  } catch (error) {
    if (error instanceof AuthorizationError) {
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
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (payload: Record<string, unknown>) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
      };

      try {
        await executePromptDiffEval(activeCtx, input, emit);
        revalidateTag(`evals:${activeCtx.tenantKey}`, { expire: 0 });
      } catch (error) {
        if (error instanceof SandboxWriteCapError || error instanceof AuthorizationError) {
          emit({ type: "error", code: error.code, error: error.message });
        } else {
          console.error("[api/evals/run POST] Failed:", error);
          emit({ type: "error", error: "Evaluation run failed unexpectedly." });
        }
      } finally {
        controller.close();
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