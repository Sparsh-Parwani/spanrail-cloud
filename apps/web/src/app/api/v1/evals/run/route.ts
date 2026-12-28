import { revalidateTag } from "next/cache";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthorizationError,
  verifyOrgApiKeyHeader,
  type OrgWorkspaceContext,
} from "@/dal/context";
import { executePromptDiffEval, runEvalRequestSchema } from "@/dal/evals";
import { consumeRateLimitBucket } from "@/dal/sandbox";
import { SandboxWriteCapError } from "@/dal/traces";
import { RateLimitError, rateLimitResponse } from "@/lib/rate-limit";

export const maxDuration = 60;
const MAX_CI_EVAL_BODY_BYTES = 64 * 1024;

const ciEvalSchema = runEvalRequestSchema.extend({
  minPassCount: z.number().int().min(1).max(50).optional(),
});

export async function POST(request: NextRequest) {
  try {
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (contentLength > MAX_CI_EVAL_BODY_BYTES) {
      return NextResponse.json(
        { error: "CI evaluation payload exceeds 64 KB limit.", code: "PAYLOAD_TOO_LARGE" },
        { status: 413 }
      );
    }

    const rawText = await request.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_CI_EVAL_BODY_BYTES) {
      return NextResponse.json(
        { error: "CI evaluation payload exceeds 64 KB limit.", code: "PAYLOAD_TOO_LARGE" },
        { status: 413 }
      );
    }

    const verified = await verifyOrgApiKeyHeader(request.headers.get("authorization"));
    if (!verified) {
      return NextResponse.json(
        { error: "Valid Bearer sr_live_* API key required.", code: "INVALID_API_KEY" },
        { status: 401 }
      );
    }

    const rl = await consumeRateLimitBucket({
      key: `ci_eval_run:org:${verified.orgId}`,
      limit: 20,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.allowed) {
      return rateLimitResponse({ message: "CI eval rate limit exceeded (20/hr).", resetAt: rl.resetAt });
    }

    let body: unknown;
    try {
      body = rawText.trim().length > 0 ? JSON.parse(rawText) : null;
    } catch {
      return NextResponse.json({ error: "Malformed JSON body." }, { status: 400 });
    }

    const parsed = ciEvalSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid CI evaluation payload.",
          fieldErrors: z.flattenError(parsed.error).fieldErrors,
        },
        { status: 400 }
      );
    }

    const orgCtx: OrgWorkspaceContext = {
      kind: "org",
      tenantKey: `org:${verified.orgId}`,
      orgId: verified.orgId,
      orgName: "API Key Org",
      orgSlug: verified.orgId,
      userId: verified.keyId,
      userEmail: "ci@spanrail.local",
      userName: verified.keyName ?? "CI Runner",
      role: "admin",
    };

    let emittedError: { code?: string; error?: string } | null = null;

    const run = await executePromptDiffEval(
      orgCtx,
      parsed.data,
      (ev) => {
        if (ev.type === "error") {
          emittedError = {
            code: typeof ev.code === "string" ? ev.code : undefined,
            error: typeof ev.error === "string" ? ev.error : undefined,
          };
        }
      },
      request.signal,
      { requireProvider: true }
    );

    if (emittedError) {
      const errInfo = emittedError as { code?: string; error?: string };
      return NextResponse.json(
        {
          ok: false,
          passed: false,
          code: errInfo.code ?? "EVAL_ERROR",
          error: errInfo.error ?? "Evaluation provider error.",
        },
        { status: 400 }
      );
    }

    if (!run) {
      return NextResponse.json(
        { ok: false, passed: false, error: "Evaluation aborted or did not complete." },
        { status: 400 }
      );
    }

    revalidateTag(`evals:${orgCtx.tenantKey}`, { expire: 0 });
    const threshold = parsed.data.minPassCount ?? run.casesTotal;
    const passed = run.status === "completed" && run.mode !== "deterministic_replay" &&
      run.casesTotal > 0 && run.results.length === run.casesTotal &&
      run.results.every((result) => result.provenance === "provider") &&
      run.casesPassedCandidate >= threshold;

    return NextResponse.json(
      {
        ok: true,
        passed,
        threshold,
        runId: run.id,
        mode: run.mode,
        casesTotal: run.casesTotal,
        casesPassedBaseline: run.casesPassedBaseline,
        casesPassedCandidate: run.casesPassedCandidate,
        avgLatencyDeltaMs: run.avgLatencyDeltaMs,
        costDeltaMicrocents: run.costDeltaMicrocents,
        results: run.results,
      },
      { status: passed ? 200 : 422 }
    );
  } catch (error) {
    if (error instanceof RateLimitError) return rateLimitResponse(error);
    if (error instanceof SandboxWriteCapError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 429 });
    }
    if (error instanceof AuthorizationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error("[api/v1/evals/run POST] Failed:", error);
    return NextResponse.json({ error: "CI evaluation run failed." }, { status: 500 });
  }
}
