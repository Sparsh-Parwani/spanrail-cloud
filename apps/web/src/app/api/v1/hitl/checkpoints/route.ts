import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { revalidateTag } from "next/cache";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  assertCapability,
  AuthorizationError,
  resolveWorkspaceContext,
  verifyOrgApiKeyHeader,
} from "@/dal/context";
import { PayloadValidationError, sanitizeEditedPayload } from "@/dal/hitl";
import { scheduleHitlMaintenance } from "@/dal/hitl-messages";
import { consumeRateLimitBucket } from "@/dal/sandbox";
import { NotFoundError, QuotaExceededError, reserveOrgTraceQuota, SandboxWriteCapError } from "@/dal/traces";
import { REQUEST_TRACE_MODEL } from "@/dal/worker-reports";
import { db } from "@/db";
import { retryOnDeadlock } from "@/lib/deadlock";
import { hitlCheckpoints, sandboxTenants, spans, traces } from "@/db/schema";
import { assertSameOriginRequest, CsrfError } from "@/lib/csrf";
import { RateLimitError, rateLimitResponse } from "@/lib/rate-limit";
import { sealValue } from "@/lib/sealed-value";
import { validateSafeCallbackUrl } from "@/lib/webhook-delivery";

const MAX_CHECKPOINT_BODY_BYTES = 64 * 1024;
const idempotencyKeySchema = z.string().trim().min(1).max(255);

class IdempotencyConflictError extends Error {
  readonly status = 422;
  readonly code = "IDEMPOTENCY_CONFLICT";
  constructor() {
    super("This Idempotency-Key was already used for a different approval request.");
  }
}

/** The same content gives the same text, whatever order its keys were written in. */
function toCanonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item
  );
}

const createExternalCheckpointSchema = z.object({
  traceId: z.string().uuid().optional(),
  externalTraceId: z.string().min(1).max(128).optional(),
  agentName: z.string().min(1).max(96),
  toolName: z.string().min(1).max(96),
  riskReason: z.string().min(3).max(500),
  irreversible: z.boolean().default(true),
  confidenceBps: z.number().int().min(0).max(10_000).nullable().optional(),
  estimatedImpactCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
  proposedPayload: z.record(z.string(), z.unknown()),
  callbackUrl: z.string().url().max(512).optional(),
  callbackSecret: z.string().min(16).max(256).optional(),
  ttlSeconds: z.number().int().min(60).max(7 * 24 * 3600).default(3600),
});

export async function POST(request: NextRequest) {
  try {
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (contentLength > MAX_CHECKPOINT_BODY_BYTES) {
      return NextResponse.json(
        { error: "Request body exceeds 64 KB limit.", code: "PAYLOAD_TOO_LARGE" },
        { status: 413 }
      );
    }

    const rawText = await request.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_CHECKPOINT_BODY_BYTES) {
      return NextResponse.json(
        { error: "Request body exceeds 64 KB limit.", code: "PAYLOAD_TOO_LARGE" },
        { status: 413 }
      );
    }

    let body: unknown;
    try {
      body = rawText.trim().length > 0 ? JSON.parse(rawText) : null;
    } catch {
      return NextResponse.json({ error: "Malformed JSON body." }, { status: 400 });
    }

    const rawKey = request.headers.get("idempotency-key");
    const parsedKey = rawKey === null ? null : idempotencyKeySchema.safeParse(rawKey);
    if (parsedKey && !parsedKey.success) {
      return NextResponse.json(
        { error: "Idempotency-Key must be 1 to 255 characters.", code: "INVALID_IDEMPOTENCY_KEY" },
        { status: 400 }
      );
    }
    const idempotencyKey = parsedKey?.data ?? null;

    const authHeader = request.headers.get("authorization");
    let target:
      | { kind: "org"; orgId: string; tenantKey: string }
      | { kind: "sandbox"; sandboxId: string; tenantKey: string };

    if (authHeader && /^Bearer\s+/i.test(authHeader)) {
      const verifiedKey = await verifyOrgApiKeyHeader(authHeader);
      if (!verifiedKey) {
        return NextResponse.json({ error: "Invalid or revoked API key.", code: "INVALID_API_KEY" }, { status: 401 });
      }
      target = { kind: "org", orgId: verifiedKey.orgId, tenantKey: `org:${verifiedKey.orgId}` };
    } else {
      assertSameOriginRequest(request);
      const ctx = await resolveWorkspaceContext();
      if (!ctx || ctx.kind === "readonly_preview") {
        return NextResponse.json(
          { error: "Authentication or Bearer sr_live_* required." },
          { status: 401 }
        );
      }
      assertCapability(ctx, "hitl:trigger");
      target =
        ctx.kind === "org"
          ? { kind: "org", orgId: ctx.orgId, tenantKey: ctx.tenantKey }
          : { kind: "sandbox", sandboxId: ctx.sandboxId, tenantKey: ctx.tenantKey };
    }

    const rl = await consumeRateLimitBucket({
      key: `hitl_create:${target.tenantKey}`,
      limit: 60,
      windowMs: 60_000,
    });
    if (!rl.allowed) {
      return rateLimitResponse({
        message: "Approval request rate limit exceeded (60 a minute).",
        resetAt: rl.resetAt,
      });
    }

    const parsed = createExternalCheckpointSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid HITL checkpoint payload.",
          fieldErrors: z.flattenError(parsed.error).fieldErrors,
        },
        { status: 400 }
      );
    }

    // The signing secret stays out of the hash: a short one could be guessed from it.
    const { callbackSecret, ...hashedFields } = parsed.data;
    const requestHash = idempotencyKey
      ? crypto.createHash("sha256").update(toCanonicalJson(hashedFields)).digest("hex")
      : null;
    const checkpointTenant =
      target.kind === "org"
        ? eq(hitlCheckpoints.orgId, target.orgId)
        : eq(hitlCheckpoints.sandboxId, target.sandboxId);
    const findFirstRequest = async (executor: Pick<typeof db, "select">) => {
      if (!idempotencyKey) return null;
      const [first] = await executor
        .select({
          id: hitlCheckpoints.id,
          traceId: hitlCheckpoints.traceId,
          state: hitlCheckpoints.state,
          requestHash: hitlCheckpoints.requestHash,
        })
        .from(hitlCheckpoints)
        .where(and(checkpointTenant, eq(hitlCheckpoints.idempotencyKey, idempotencyKey)))
        .limit(1);
      if (!first) return null;
      if (first.requestHash !== requestHash) throw new IdempotencyConflictError();
      return { id: first.id, traceId: first.traceId, state: first.state, deduplicated: true };
    };

    // A repeated request was checked the first time, so its address is not looked up again.
    const repeated = await findFirstRequest(db);

    let safeCallbackUrl: string | null = null;
    if (parsed.data.callbackUrl && !repeated) {
      const check = await validateSafeCallbackUrl(parsed.data.callbackUrl);
      if (!check.ok && check.temporary) {
        return NextResponse.json(
          { error: check.error, code: "CALLBACK_LOOKUP_FAILED" },
          { status: 503, headers: { "Retry-After": "2" } }
        );
      }
      if (!check.ok) {
        return NextResponse.json(
          { error: check.error, code: "UNSAFE_CALLBACK_URL" },
          { status: 400 }
        );
      }
      safeCallbackUrl = check.url;
    }

    const safePayload = sanitizeEditedPayload(parsed.data.proposedPayload, true, "proposedPayload") ?? {};
    const expiresAt = new Date(Date.now() + parsed.data.ttlSeconds * 1000);

    const traceTenant =
      target.kind === "org" ? eq(traces.orgId, target.orgId) : eq(traces.sandboxId, target.sandboxId);

    const created = repeated ?? await retryOnDeadlock(() => db.transaction(async (tx) => {
      // 0. A repeated key returns the first request, before anything is counted or written.
      if (idempotencyKey) {
        const lockName = `hitl_request:${target.tenantKey}:${idempotencyKey}`;
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockName}, 0))`);
        const first = await findFirstRequest(tx);
        if (first) return first;
      }

      // 1. Atomic sandbox write-count increment INSIDE transaction
      if (target.kind === "sandbox") {
        const sbUpdated = await tx
          .update(sandboxTenants)
          .set({
            writeCount: sql`${sandboxTenants.writeCount} + 1`,
          })
          .where(
            and(
              eq(sandboxTenants.id, target.sandboxId),
              sql`${sandboxTenants.writeCount} + 1 <= 250`
            )
          )
          .returning({ id: sandboxTenants.id });

        if (sbUpdated.length === 0) {
          throw new SandboxWriteCapError();
        }
      }

      let traceId = parsed.data.traceId;
      let spanId: string | null = null;

      // 2. If caller supplied traceId, verify ownership & isFixtureBase = false (blocks cross-tenant write IDOR & fixture poisoning)
      if (traceId) {
        const [ownedTrace] = await tx
          .select({ id: traces.id })
          .from(traces)
          .where(
            and(
              eq(traces.id, traceId),
              eq(traces.isFixtureBase, false),
              traceTenant
            )
          )
          .limit(1);

        if (!ownedTrace) {
          throw new NotFoundError("Trace not found in active workspace.");
        }
      } else {
        const externalTraceId =
          parsed.data.externalTraceId ?? `tr_hitl_${crypto.randomBytes(8).toString("hex")}`;
        const [newTrace] = await tx
          .insert(traces)
          .values({
            orgId: target.kind === "org" ? target.orgId : null,
            sandboxId: target.kind === "sandbox" ? target.sandboxId : null,
            isFixtureBase: false,
            externalTraceId,
            serviceName: parsed.data.agentName,
            environment: target.kind === "sandbox" ? "sandbox" : "production",
            promptVersion: "sdk",
            model: REQUEST_TRACE_MODEL,
            provider: "custom",
            status: "pending_approval",
            guardrailHit: "hitl_pause",
            latencyMs: 1,
            tokensIn: 0,
            tokensOut: 0,
            costMicrocents: 0,
            confidenceBps: parsed.data.confidenceBps ?? null,
            tags: ["sdk-hitl", "hitl_pause"],
            startedAt: new Date(),
          })
          .onConflictDoNothing()
          .returning({ id: traces.id });

        if (newTrace) {
          if (target.kind === "org") await reserveOrgTraceQuota(tx, target.orgId, 1);
          traceId = newTrace.id;
          const [gateSpan] = await tx
            .insert(spans)
            .values({
              traceId,
              parentSpanId: null,
              name: `hitl.gate:${parsed.data.toolName}`,
              kind: "hitl",
              status: "pending_approval",
              startOffsetMs: 0,
              durationMs: 1,
              attributesJson: {
                source: "external_sdk",
                tool: parsed.data.toolName,
                proposed_payload: safePayload,
              },
            })
            .returning({ id: spans.id });
          spanId = gateSpan?.id ?? null;
        } else {
          // The run already sent a trace with this ID: the request belongs to it.
          const [runTrace] = await tx
            .select({ id: traces.id })
            .from(traces)
            .where(and(eq(traces.externalTraceId, externalTraceId), eq(traces.isFixtureBase, false), traceTenant))
            .limit(1);
          if (!runTrace) throw new NotFoundError("Trace not found in active workspace.");
          traceId = runTrace.id;
        }
      }

      const checkpointId = crypto.randomUUID();
      const ownSecret = callbackSecret?.trim();
      const [cp] = await tx
        .insert(hitlCheckpoints)
        .values({
          id: checkpointId,
          orgId: target.kind === "org" ? target.orgId : null,
          sandboxId: target.kind === "sandbox" ? target.sandboxId : null,
          traceId,
          spanId,
          sourceKind: "sdk",
          callbackUrl: safeCallbackUrl,
          callbackSecret: ownSecret
            ? sealValue(ownSecret, { purpose: "request-signing", tenantKey: target.tenantKey, rowId: checkpointId })
            : null,
          webhookStatus: safeCallbackUrl ? "pending" : null,
          expiresAt,
          idempotencyKey,
          requestHash,
          agentName: parsed.data.agentName,
          toolName: parsed.data.toolName,
          riskReason: parsed.data.riskReason,
          irreversible: parsed.data.irreversible,
          confidenceBps: parsed.data.confidenceBps ?? null,
          estimatedImpactCents: parsed.data.estimatedImpactCents ?? null,
          proposedPayload: safePayload,
          state: "PENDING_APPROVAL",
          version: 1,
        })
        .returning({
          id: hitlCheckpoints.id,
          traceId: hitlCheckpoints.traceId,
          state: hitlCheckpoints.state,
        });

      return { ...cp!, deduplicated: false };
    }));

    if (!created.deduplicated) {
      revalidateTag(`hitl:${target.tenantKey}`, { expire: 0 });
      revalidateTag(`traces:${target.tenantKey}`, { expire: 0 });
    }
    scheduleHitlMaintenance();

    return NextResponse.json(
      {
        checkpointId: created.id,
        traceId: created.traceId,
        state: created.state,
        pollUrl: `/api/v1/hitl/checkpoints/${created.id}`,
        deduplicated: created.deduplicated,
      },
      { status: created.deduplicated ? 200 : 201 }
    );
  } catch (error) {
    if (error instanceof RateLimitError) return rateLimitResponse(error);
    if (error instanceof NotFoundError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 404 });
    }
    if (error instanceof QuotaExceededError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof SandboxWriteCapError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 429 });
    }
    if (
      error instanceof CsrfError ||
      error instanceof AuthorizationError ||
      error instanceof PayloadValidationError ||
      error instanceof IdempotencyConflictError
    ) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error("[api/v1/hitl/checkpoints POST] Failed:", error);
    return NextResponse.json({ error: "Failed to create HITL checkpoint." }, { status: 500 });
  }
}