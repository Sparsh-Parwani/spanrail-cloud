import { revalidateTag } from "next/cache";
import { after, type NextRequest, NextResponse } from "next/server";
import {
  assertCapability,
  AuthorizationError,
  resolveWorkspaceContext,
  verifyOrgApiKeyHeader,
} from "@/dal/context";
import { scheduleHitlMaintenance } from "@/dal/hitl-messages";
import { consumeRateLimitBucket } from "@/dal/sandbox";
import {
  ingestTraceBatch,
  QuotaExceededError,
  SandboxWriteCapError,
} from "@/dal/traces";
import { assertSameOriginRequest, CsrfError } from "@/lib/csrf";
import { mapOtlpToSpanrailTraces } from "@/lib/otlp";
import { ingestPolarTraceEvent } from "@/lib/polar";
import { RateLimitError, rateLimitResponse } from "@/lib/rate-limit";

const MAX_OTLP_BYTES = 256 * 1024;

export async function POST(request: NextRequest) {
  try {
    const rawText = await request.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_OTLP_BYTES) {
      return NextResponse.json({ error: "OTLP payload exceeds 256 KB limit." }, { status: 413 });
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawText);
    } catch {
      return NextResponse.json({ error: "Malformed OTLP JSON payload." }, { status: 400 });
    }

    const authHeader = request.headers.get("authorization");
    let target: { kind: "org"; orgId: string } | { kind: "sandbox"; sandboxId: string };
    let tenantTagKey: string;

    if (authHeader && /^Bearer\s+/i.test(authHeader)) {
      const verified = await verifyOrgApiKeyHeader(authHeader);
      if (!verified) {
        return NextResponse.json({ error: "Invalid API key." }, { status: 401 });
      }
      target = { kind: "org", orgId: verified.orgId };
      tenantTagKey = `org:${verified.orgId}`;
    } else {
      assertSameOriginRequest(request);
      const ctx = await resolveWorkspaceContext();
      if (!ctx || ctx.kind === "readonly_preview") {
        return NextResponse.json({ error: "Bearer sr_live_* or workspace session required." }, { status: 401 });
      }
      assertCapability(ctx, "trace:ingest");
      const rl = await consumeRateLimitBucket({
        key: `otlp_ingest:${ctx.tenantKey}`,
        limit: 60,
        windowMs: 60_000,
      });
      if (!rl.allowed) {
        return rateLimitResponse({ message: "OTLP ingestion rate limit exceeded (60 req/min).", resetAt: rl.resetAt });
      }
      target =
        ctx.kind === "org"
          ? { kind: "org", orgId: ctx.orgId }
          : { kind: "sandbox", sandboxId: ctx.sandboxId };
      tenantTagKey = ctx.tenantKey;
    }

    let mapped: { traces: Array<Record<string, unknown>> };
    try {
      mapped = mapOtlpToSpanrailTraces(rawJson);
    } catch {
      return NextResponse.json({ error: "Invalid OTLP resourceSpans structure." }, { status: 400 });
    }

    const idempotencyKey = request.headers.get("idempotency-key")?.slice(0, 128) ?? null;
    const result = await ingestTraceBatch({
      target,
      rawPayload: mapped,
      incremental: true,
      idempotencyKey,
    });

    scheduleHitlMaintenance();
    if (!result.deduplicated) {
      revalidateTag(`traces:${tenantTagKey}`, { expire: 0 });
      if (result.linkedCheckpointIds.length > 0) revalidateTag(`hitl:${tenantTagKey}`, { expire: 0 });
      if (target.kind === "org" && result.insertedCount > 0 && result.polarExternalCustomerId) {
        const extCust = result.polarExternalCustomerId;
        const orgId = target.orgId;
        const count = result.insertedCount;
        const svc = result.primaryServiceName;
        after(async () => {
          await ingestPolarTraceEvent({
            externalCustomerId: extCust,
            orgId,
            traceCount: count,
            serviceName: svc,
          });
        });
      }
    }

    // Standard OTLP/HTTP JSON response includes partialSuccess alongside Spanrail metadata
    return NextResponse.json(
      {
        partialSuccess: {},
        spanrail: {
          insertedCount: result.insertedCount,
          deduplicated: result.deduplicated,
          traceIds: result.traceIds,
          redactionsApplied: result.redactionsApplied,
          loopsBlocked: result.loopsBlocked,
          linkedCheckpointIds: result.linkedCheckpointIds,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof RateLimitError) return rateLimitResponse(error);
    if (error instanceof CsrfError || error instanceof AuthorizationError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof QuotaExceededError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 402 });
    }
    if (error instanceof SandboxWriteCapError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 429 });
    }
    console.error("[api/v1/otlp/v1/traces POST] Failed:", error);
    return NextResponse.json({ error: "Failed to ingest OTLP traces." }, { status: 500 });
  }
}