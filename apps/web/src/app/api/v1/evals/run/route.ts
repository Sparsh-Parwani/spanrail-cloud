import { revalidateTag } from "next/cache";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyOrgApiKeyHeader, type OrgWorkspaceContext } from "@/dal/context";
import { executePromptDiffEval, runEvalRequestSchema } from "@/dal/evals";
import { consumeRateLimitBucket } from "@/dal/sandbox";

export const maxDuration = 60;

const ciEvalSchema = runEvalRequestSchema.extend({
  minPassCount: z.number().int().min(1).max(50).optional(),
});

/**
 * CI / GitHub Actions API-key authenticated Prompt-Diff Eval Regression Gate.
 */
export async function POST(request: NextRequest) {
  const verified = await verifyOrgApiKeyHeader(request.headers.get("authorization"));
  if (!verified) {
    return NextResponse.json({ error: "Valid Bearer sr_live_* API key required." }, { status: 401 });
  }

  const rl = await consumeRateLimitBucket({
    key: `ci_eval_run:org:${verified.orgId}`,
    limit: 20,
    windowMs: 60 * 60 * 1000,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "CI eval rate limit exceeded (20/hr)." }, { status: 429 });
  }

  const body = await request.json().catch(() => null);
  const parsed = ciEvalSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid CI evaluation payload.", fieldErrors: z.flattenError(parsed.error).fieldErrors },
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

  const run = await executePromptDiffEval(
    orgCtx,
    parsed.data,
    () => {
      // Synchronous CI response collects final summary
    },
    request.signal
  );

  if (!run) {
    return NextResponse.json({ ok: false, error: "Evaluation did not complete." }, { status: 500 });
  }

  revalidateTag(`evals:${orgCtx.tenantKey}`, { expire: 0 });
  const threshold = parsed.data.minPassCount ?? run.casesTotal;
  const passed = run.casesPassedCandidate >= threshold;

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
}