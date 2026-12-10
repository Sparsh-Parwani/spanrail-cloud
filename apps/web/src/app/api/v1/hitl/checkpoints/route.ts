import crypto from "node:crypto";
import { revalidateTag } from "next/cache";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  assertCapability,
  AuthorizationError,
  resolveWorkspaceContext,
  verifyOrgApiKeyHeader,
} from "@/dal/context";
import { sanitizeEditedPayload } from "@/dal/hitl";
import { consumeRateLimitBucket } from "@/dal/sandbox";
import { incrementSandboxWriteCount } from "@/dal/traces";
import { db } from "@/db";
import { hitlCheckpoints, spans, traces } from "@/db/schema";
import { assertSameOriginRequest, CsrfError } from "@/lib/csrf";
import { validateSafeCallbackUrl } from "@/lib/webhook-delivery";

const createExternalCheckpointSchema = z.object({
  traceId: z.string().uuid().optional(),
  externalTraceId: z.string().min(1).max(128).optional(),
  agentName: z.string().min(1).max(96),
  toolName: z.string().min(1).max(96),
  riskReason: z.string().min(3).max(500),
  irreversible: z.boolean().default(true),
  confidenceBps: z.number().int().min(0).max(10_000).default(7500),
  estimatedImpactCents: z.number().int().min(0).max(100_000_000).default(0),
  proposedPayload: z.record(z.string(), z.unknown()),
  callbackUrl: z.string().url().max(512).optional(),
  ttlSeconds: z.number().int().min(60).max(7 * 24 * 3600).default(3600),
});

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get("authorization");
    let target: { kind: "org"; orgId: string; tenantKey: string } | { kind: "sandbox"; sandboxId: string; tenantKey: string };

    if (authHeader && /^Bearer\s+/i.test(authHeader)) {
      const verifiedKey = await verifyOrgApiKeyHeader(authHeader);
      if (!verifiedKey) {
        return NextResponse.json({ error: "Invalid or revoked API key." }, { status: 401 });
      }
      target = { kind: "org", orgId: verifiedKey.orgId, tenantKey: `org:${verifiedKey.orgId}` };
    } else {
      assertSameOriginRequest(request);
      const ctx = await resolveWorkspaceContext();
      if (!ctx || ctx.kind === "readonly_preview") {
        return NextResponse.json({ error: "Authentication or Bearer sr_live_* required." }, { status: 401 });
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
      return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });
    }

    const body = await request.json().catch(() => null);
    const parsed = createExternalCheckpointSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid HITL checkpoint payload.", fieldErrors: z.flattenError(parsed.error).fieldErrors },
        { status: 400 }
      );
    }

    let safeCallbackUrl: string | null = null;
    if (parsed.data.callbackUrl) {
      const check = await validateSafeCallbackUrl(parsed.data.callbackUrl);
      if (!check.ok) {
        return NextResponse.json({ error: check.error, code: "UNSAFE_CALLBACK_URL" }, { status: 400 });
      }
      safeCallbackUrl = check.url;
    }

    const safePayload = sanitizeEditedPayload(parsed.data.proposedPayload, true) ?? {};
    const expiresAt = new Date(Date.now() + parsed.data.ttlSeconds * 1000);

    if (target.kind === "sandbox") {
      await incrementSandboxWriteCount(target.sandboxId, 1);
    }

    const created = await db.transaction(async (tx) => {
      let traceId = parsed.data.traceId;
      let spanId: string | null = null;

      if (!traceId) {
        const [newTrace] = await tx
          .insert(traces)
          .values({
            orgId: target.kind === "org" ? target.orgId : null,
            sandboxId: target.kind === "sandbox" ? target.sandboxId : null,
            isFixtureBase: false,
            externalTraceId:
              parsed.data.externalTraceId ?? `tr_hitl_${crypto.randomBytes(8).toString("hex")}`,
            serviceName: parsed.data.agentName,
            environment: target.kind === "sandbox" ? "sandbox" : "production",
            promptVersion: "sdk",
            model: "external-sdk",
            provider: "custom",
            status: "pending_approval",
            guardrailHit: "hitl_pause",
            latencyMs: 1,
            tokensIn: 0,
            tokensOut: 0,
            costMicrocents: 0,
            confidenceBps: parsed.data.confidenceBps,
            tags: ["sdk-hitl", "hitl_pause"],
            startedAt: new Date(),
          })
          .returning({ id: traces.id });

        traceId = newTrace!.id;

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
      }

      const [cp] = await tx
        .insert(hitlCheckpoints)
        .values({
          orgId: target.kind === "org" ? target.orgId : null,
          sandboxId: target.kind === "sandbox" ? target.sandboxId : null,
          traceId,
          spanId,
          sourceKind: "sdk",
          callbackUrl: safeCallbackUrl,
          webhookStatus: safeCallbackUrl ? "pending" : null,
          expiresAt,
          agentName: parsed.data.agentName,
          toolName: parsed.data.toolName,
          riskReason: parsed.data.riskReason,
          irreversible: parsed.data.irreversible,
          confidenceBps: parsed.data.confidenceBps,
          estimatedImpactCents: parsed.data.estimatedImpactCents,
          proposedPayload: safePayload,
          state: "PENDING_APPROVAL",
          version: 1,
        })
        .returning({ id: hitlCheckpoints.id, traceId: hitlCheckpoints.traceId, state: hitlCheckpoints.state });

      return cp!;
    });

    revalidateTag(`hitl:${target.tenantKey}`, { expire: 0 });
    revalidateTag(`traces:${target.tenantKey}`, { expire: 0 });

    return NextResponse.json(
      {
        checkpointId: created.id,
        traceId: created.traceId,
        state: created.state,
        pollUrl: `/api/v1/hitl/checkpoints/${created.id}`,
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof CsrfError || error instanceof AuthorizationError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    console.error("[api/v1/hitl/checkpoints POST] Failed:", error);
    return NextResponse.json({ error: "Failed to create HITL checkpoint." }, { status: 500 });
  }
}