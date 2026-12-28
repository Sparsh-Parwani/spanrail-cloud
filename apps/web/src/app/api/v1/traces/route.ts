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
  queryTracesPage,
  QuotaExceededError,
  SandboxWriteCapError,
} from "@/dal/traces";
import { assertSameOriginRequest, CsrfError } from "@/lib/csrf";
import { ingestPolarTraceEvent } from "@/lib/polar";
import { RateLimitError, rateLimitResponse } from "@/lib/rate-limit";

const MAX_INGEST_BYTES = 256 * 1024;

export async function GET(request: NextRequest) {
  try {
    const ctx = await resolveWorkspaceContext();
    if (!ctx) {
      return NextResponse.json(
        { error: "Workspace session or sandbox cookie required." },
        { status: 401 }
      );
    }

    const sp = request.nextUrl.searchParams;
    const page = await queryTracesPage(ctx, {
      cursor: sp.get("cursor") ?? undefined,
      limit: sp.get("limit") ? Number(sp.get("limit")) : undefined,
      q: sp.get("q") ?? undefined,
      status:
        (sp.get("status") as "all" | "ok" | "error" | "pending_approval" | "blocked" | "cached" | null) ??
        undefined,
      service: sp.get("service") ?? undefined,
      guardrail:
        (sp.get("guardrail") as
          | "all"
          | "pii_redacted"
          | "loop_broken"
          | "spend_gate"
          | "semantic_cache"
          | "hitl_pause"
          | null) ?? undefined,
      env: (sp.get("env") as "all" | "production" | "staging" | "sandbox" | null) ?? undefined,
      sort:
        (sp.get("sort") as "started_at" | "latency_ms" | "cost_microcents" | null) ?? undefined,
      dir: (sp.get("dir") as "desc" | "asc" | null) ?? undefined,
    });

    return NextResponse.json(page, { status: 200 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error("[api/v1/traces GET] Failed:", error);
    return NextResponse.json({ error: "Failed to query traces." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (contentLength > MAX_INGEST_BYTES) {
      return NextResponse.json(
        { error: "Payload exceeds 256 KB maximum ingestion limit.", code: "PAYLOAD_TOO_LARGE" },
        { status: 413 }
      );
    }

    const rawText = await request.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_INGEST_BYTES) {
      return NextResponse.json(
        { error: "Payload exceeds 256 KB maximum ingestion limit.", code: "PAYLOAD_TOO_LARGE" },
        { status: 413 }
      );
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawText);
    } catch {
      return NextResponse.json({ error: "Malformed JSON body." }, { status: 400 });
    }

    const authHeader = request.headers.get("authorization");
    let target: { kind: "org"; orgId: string } | { kind: "sandbox"; sandboxId: string };
    let tenantTagKey: string;

    if (authHeader && /^Bearer\s+/i.test(authHeader)) {
      const verifiedKey = await verifyOrgApiKeyHeader(authHeader);
      if (!verifiedKey) {
        return NextResponse.json(
          { error: "Invalid or revoked Spanrail API key.", code: "INVALID_API_KEY" },
          { status: 401 }
        );
      }
      target = { kind: "org", orgId: verifiedKey.orgId };
      tenantTagKey = `org:${verifiedKey.orgId}`;
    } else {
      assertSameOriginRequest(request);
      const ctx = await resolveWorkspaceContext();
      if (!ctx || ctx.kind === "readonly_preview") {
        return NextResponse.json(
          { error: "Authentication or Bearer sr_live_* API key required." },
          { status: 401 }
        );
      }
      assertCapability(ctx, "trace:ingest");

      const rl = await consumeRateLimitBucket({
        key: `ingest_cookie:${ctx.tenantKey}`,
        limit: 60,
        windowMs: 60_000,
      });
      if (!rl.allowed) {
        return rateLimitResponse({ message: "Ingestion rate limit exceeded (60 req/min).", resetAt: rl.resetAt });
      }

      target =
        ctx.kind === "org"
          ? { kind: "org", orgId: ctx.orgId }
          : { kind: "sandbox", sandboxId: ctx.sandboxId };
      tenantTagKey = ctx.tenantKey;
    }

    const idempotencyKey = request.headers.get("idempotency-key")?.slice(0, 128) ?? null;

    const result = await ingestTraceBatch({
      target,
      rawPayload: rawJson,
      idempotencyKey,
    });

    scheduleHitlMaintenance();
    if (!result.deduplicated) {
      revalidateTag(`traces:${tenantTagKey}`, { expire: 0 });
      if (result.linkedCheckpointIds.length > 0) revalidateTag(`hitl:${tenantTagKey}`, { expire: 0 });
      if (target.kind === "org") {
        revalidateTag(`billing:${target.orgId}`, { expire: 0 });
        if (result.insertedCount > 0 && result.polarExternalCustomerId) {
          const externalCustomerId = result.polarExternalCustomerId;
          const orgId = target.orgId;
          const count = result.insertedCount;
          const serviceName = result.primaryServiceName;
          after(async () => {
            await ingestPolarTraceEvent({
              externalCustomerId,
              orgId,
              traceCount: count,
              serviceName,
            });
          });
        }
      }
    }

    return NextResponse.json(
      {
        ok: true,
        deduplicated: result.deduplicated,
        insertedCount: result.insertedCount,
        traceIds: result.traceIds,
        externalTraceIds: result.externalTraceIds,
        redactionsApplied: result.redactionsApplied,
        loopsBlocked: result.loopsBlocked,
        linkedCheckpointIds: result.linkedCheckpointIds,
      },
      { status: result.deduplicated ? 200 : 201 }
    );
  } catch (error) {
    if (error instanceof RateLimitError) return rateLimitResponse(error);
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
    console.error("[api/v1/traces POST] Failed:", error);
    return NextResponse.json({ error: "Failed to ingest trace batch." }, { status: 500 });
  }
}