"use server";

import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { updateTag } from "next/cache";
import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import {
  assertCapability,
  AuthorizationError,
  requireWorkspaceContext,
} from "@/dal/context";
import {
  createCustomEvalCase,
  createEvalCaseSchema,
  deleteCustomEvalCase,
  promoteTraceToEvalCase,
  type CustomEvalCaseDto,
} from "@/dal/eval-cases";
import {
  ConflictError,
  CheckpointExpiredError,
  decideHitlCheckpoint,
  PayloadValidationError,
  type HitlCheckpointDto,
} from "@/dal/hitl";
import { consumeRateLimitBucket } from "@/dal/sandbox";
import {
  ensureTenantWebhookSigningSecret,
  rotateTenantWebhookSigningSecret,
  updatePolicyPatchSchema,
  updateTenantPolicy,
} from "@/dal/settings";
import {
  incrementSandboxWriteCount,
  mutateTraceFlag,
  NotFoundError,
  QuotaExceededError,
  SandboxWriteCapError,
  SimulatedFailureError,
} from "@/dal/traces";
import { db } from "@/db";
import { apikey, member } from "@/db/schema";
import { auth } from "@/lib/auth";
import type { GuardrailPolicyConfig } from "@/lib/guardrails";
import {
  createVerifiedOrgCheckoutSession,
  processPolarWebhookIdempotently,
} from "@/lib/polar";
import { deliverSignedHitlWebhook } from "@/lib/webhook-delivery";

export type ActionResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: string;
      code?: string;
      status?: number;
      fieldErrors?: Record<string, string[] | undefined>;
    };

function mapActionError(error: unknown): ActionResult<never> {
  if (error instanceof AuthorizationError) {
    return { ok: false, error: error.message, code: error.code, status: error.status };
  }
  if (error instanceof ConflictError || error instanceof CheckpointExpiredError) {
    return { ok: false, error: error.message, code: error.code, status: error.status };
  }
  if (error instanceof PayloadValidationError) {
    return { ok: false, error: error.message, code: error.code, status: error.status };
  }
  if (error instanceof SimulatedFailureError) {
    return { ok: false, error: error.message, code: error.code, status: error.status };
  }
  if (error instanceof NotFoundError) {
    return { ok: false, error: error.message, code: error.code, status: error.status };
  }
  if (error instanceof QuotaExceededError) {
    return { ok: false, error: error.message, code: error.code, status: error.status };
  }
  if (error instanceof SandboxWriteCapError) {
    return { ok: false, error: error.message, code: error.code, status: error.status };
  }
  console.error("[action] Unhandled error:", error);
  return {
    ok: false,
    error: "An unexpected server error occurred while saving your change.",
    code: "INTERNAL_ERROR",
    status: 500,
  };
}

const toggleTraceFlagSchema = z.object({
  traceId: z.string().uuid(),
  field: z.enum(["starred", "reviewed"]),
  value: z.boolean(),
});

export async function toggleTraceFlagAction(
  rawInput: z.infer<typeof toggleTraceFlagSchema>
): Promise<ActionResult<{ traceId: string; field: "starred" | "reviewed"; value: boolean }>> {
  const parsed = toggleTraceFlagSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Invalid trace mutation input.",
      code: "VALIDATION_ERROR",
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    };
  }

  try {
    const ctx = await requireWorkspaceContext();
    const data = await mutateTraceFlag(ctx, parsed.data);
    updateTag(`traces:${ctx.tenantKey}`);
    return { ok: true, data };
  } catch (error) {
    return mapActionError(error);
  }
}

const decideHitlSchema = z.object({
  checkpointId: z.string().uuid(),
  expectedVersion: z.number().int().min(1),
  decision: z.enum(["approve", "edit_approve", "reject"]),
  editedPayload: z.record(z.string(), z.unknown()).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

export async function decideHitlCheckpointAction(
  rawInput: z.infer<typeof decideHitlSchema>
): Promise<ActionResult<{ checkpoint: HitlCheckpointDto; resumedSpanId: string | null }>> {
  const parsed = decideHitlSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Invalid HITL decision payload.",
      code: "VALIDATION_ERROR",
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    };
  }

  try {
    const ctx = await requireWorkspaceContext();
    const data = await decideHitlCheckpoint(ctx, parsed.data);

    if (data.callbackUrl) {
      const targetUrl = data.callbackUrl;
      const cpId = data.checkpoint.id;
      const signingSecret =
        data.callbackSecret || (await ensureTenantWebhookSigningSecret(ctx));
      const webhookPayload = {
        event: "hitl.checkpoint.decided",
        checkpointId: cpId,
        traceId: data.checkpoint.traceId,
        decision: parsed.data.decision,
        state: data.checkpoint.state,
        editedPayload: data.checkpoint.editedPayload,
        decisionNote: data.checkpoint.decisionNote,
        decidedByLabel: data.checkpoint.decidedByLabel,
        decidedAt: data.checkpoint.decidedAt,
      };
      after(async () => {
        await deliverSignedHitlWebhook({
          checkpointId: cpId,
          callbackUrl: targetUrl,
          signingSecret,
          payload: webhookPayload,
        });
      });
    }

    updateTag(`hitl:${ctx.tenantKey}`);
    updateTag(`traces:${ctx.tenantKey}`);

    // Strictly return allowlisted fields — NEVER serialize callbackUrl or callbackSecret to browser
    return {
      ok: true,
      data: {
        checkpoint: data.checkpoint,
        resumedSpanId: data.resumedSpanId,
      },
    };
  } catch (error) {
    return mapActionError(error);
  }
}

export async function updateGuardrailPolicyAction(
  rawPatch: z.infer<typeof updatePolicyPatchSchema>
): Promise<ActionResult<GuardrailPolicyConfig>> {
  const parsed = updatePolicyPatchSchema.safeParse(rawPatch);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Invalid guardrail policy settings.",
      code: "VALIDATION_ERROR",
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    };
  }

  try {
    const ctx = await requireWorkspaceContext();
    const data = await updateTenantPolicy(ctx, parsed.data);
    updateTag(`policies:${ctx.tenantKey}`);
    return { ok: true, data };
  } catch (error) {
    return mapActionError(error);
  }
}

export async function rotateWebhookSigningSecretAction(): Promise<
  ActionResult<{ webhookSigningSecret: string }>
> {
  try {
    const ctx = await requireWorkspaceContext();
    const webhookSigningSecret = await rotateTenantWebhookSigningSecret(ctx);
    updateTag(`settings:${ctx.tenantKey}`);
    return { ok: true, data: { webhookSigningSecret } };
  } catch (error) {
    return mapActionError(error);
  }
}

const orgCheckoutSchema = z.object({
  slug: z.enum(["pro", "scale"]),
});

export async function createOrgCheckoutAction(
  rawInput: z.infer<typeof orgCheckoutSchema>
): Promise<ActionResult<{ checkoutUrl: string }>> {
  const parsed = orgCheckoutSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Invalid subscription plan.", code: "VALIDATION_ERROR" };
  }

  try {
    const ctx = await requireWorkspaceContext();
    assertCapability(ctx, "billing:manage");
    if (ctx.kind !== "org") {
      throw new AuthorizationError("Sign in as an org admin to upgrade via Polar.sh.", 403);
    }

    const session = await createVerifiedOrgCheckoutSession({
      slug: parsed.data.slug,
      orgId: ctx.orgId,
      userId: ctx.userId,
      userEmail: ctx.userEmail,
    });
    return { ok: true, data: session };
  } catch (error) {
    return mapActionError(error);
  }
}

export async function replayIdempotencyWebhookTestAction(): Promise<
  ActionResult<{
    webhookId: string;
    firstDelivery: "processed" | "deduplicated" | "ignored";
    secondDelivery: "processed" | "deduplicated" | "ignored";
    quotaDeltaTotal: number;
  }>
> {
  try {
    const ctx = await requireWorkspaceContext();
    assertCapability(ctx, "billing:replay_test");

    const rl = await consumeRateLimitBucket({
      key: `webhook_replay:${ctx.tenantKey}`,
      limit: 10,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.allowed) {
      return {
        ok: false,
        error: "Replay test rate limit reached (10/hr). Try again later.",
        code: "RATE_LIMITED",
        status: 429,
      };
    }

    if (ctx.kind === "sandbox") {
      await incrementSandboxWriteCount(ctx.sandboxId, 1);
    }

    const nonce = crypto.randomBytes(6).toString("hex");
    const webhookId = `evt_idempotency_demo_${nonce}`;
    const orgIdHint = ctx.kind === "org" ? ctx.orgId : `sandbox:${ctx.sandboxId}`;

    const sharedPayload = {
      type: "order.replay_verification",
      data: {
        id: `sub_demo_${nonce}`,
        metadata: {
          referenceId: orgIdHint,
        },
        note: "Spanrail Cloud idempotency verification event",
      },
    };

    const first = await processPolarWebhookIdempotently({
      webhookId,
      eventType: "order.replay_verification",
      payload: sharedPayload,
      orgIdHint,
      revalidate: false,
    });

    const second = await processPolarWebhookIdempotently({
      webhookId,
      eventType: "order.replay_verification",
      payload: sharedPayload,
      orgIdHint,
      revalidate: false,
    });

    updateTag(`billing:${ctx.kind === "org" ? ctx.orgId : ctx.sandboxId}`);

    return {
      ok: true,
      data: {
        webhookId,
        firstDelivery: first.outcome,
        secondDelivery: second.outcome,
        quotaDeltaTotal: first.quotaDelta + second.quotaDelta,
      },
    };
  } catch (error) {
    return mapActionError(error);
  }
}

const createApiKeySchema = z.object({
  name: z.string().min(2).max(64),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

export async function createOrgApiKeyAction(
  rawInput: z.infer<typeof createApiKeySchema>
): Promise<ActionResult<{ id: string; name: string; rawKey: string; maskedKey: string }>> {
  const parsed = createApiKeySchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Provide a descriptive API key name (2-64 characters).",
      code: "VALIDATION_ERROR",
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    };
  }

  try {
    const ctx = await requireWorkspaceContext();
    assertCapability(ctx, "apiKey:manage");
    if (ctx.kind !== "org") {
      throw new AuthorizationError(
        "Sign in to an organization to provision sr_live_* API keys.",
        403,
        "SANDBOX_RESTRICTED"
      );
    }

    const created = await auth.api.createApiKey({
      body: {
        name: parsed.data.name.trim(),
        organizationId: ctx.orgId,
        prefix: "sr_live_",
        ...(parsed.data.expiresInDays
          ? { expiresIn: parsed.data.expiresInDays * 24 * 60 * 60 }
          : {}),
      },
      headers: await headers(),
    });

    updateTag(`settings:${ctx.tenantKey}`);

    return {
      ok: true,
      data: {
        id: created.id,
        name: created.name ?? parsed.data.name.trim(),
        rawKey: created.key,
        maskedKey: `${created.prefix ?? "sr_live_"}${created.start ?? "****"}...`,
      },
    };
  } catch (error) {
    return mapActionError(error);
  }
}

const revokeApiKeySchema = z.object({
  keyId: z.string().min(1).max(128),
});

export async function revokeOrgApiKeyAction(
  rawInput: z.infer<typeof revokeApiKeySchema>
): Promise<ActionResult<{ revokedId: string }>> {
  const parsed = revokeApiKeySchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Invalid API key identifier.", code: "VALIDATION_ERROR" };
  }

  try {
    const ctx = await requireWorkspaceContext();
    assertCapability(ctx, "apiKey:manage");
    if (ctx.kind !== "org") {
      throw new AuthorizationError("Organization admin session required.", 403);
    }

    const deleted = await db
      .delete(apikey)
      .where(and(eq(apikey.id, parsed.data.keyId), eq(apikey.referenceId, ctx.orgId)))
      .returning({ id: apikey.id });

    if (deleted.length === 0) {
      throw new NotFoundError("API key not found in active organization.");
    }

    updateTag(`settings:${ctx.tenantKey}`);
    return { ok: true, data: { revokedId: deleted[0]!.id } };
  } catch (error) {
    return mapActionError(error);
  }
}

const updateMemberRoleSchema = z.object({
  memberId: z.string().min(1).max(128),
  role: z.enum(["admin", "approver", "viewer"]),
});

export async function updateOrgMemberRoleAction(
  rawInput: z.infer<typeof updateMemberRoleSchema>
): Promise<ActionResult<{ memberId: string; role: string }>> {
  const parsed = updateMemberRoleSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Invalid member role update.", code: "VALIDATION_ERROR" };
  }

  try {
    const ctx = await requireWorkspaceContext();
    assertCapability(ctx, "member:manage");
    if (ctx.kind !== "org") {
      throw new AuthorizationError("Organization admin session required.", 403);
    }

    const [target] = await db
      .select({ id: member.id, role: member.role, userId: member.userId })
      .from(member)
      .where(and(eq(member.id, parsed.data.memberId), eq(member.organizationId, ctx.orgId)))
      .limit(1);

    if (!target) {
      throw new NotFoundError("Organization member not found.");
    }
    if (target.role === "owner") {
      throw new AuthorizationError("Cannot demote the organization owner.", 403);
    }
    if (target.userId === ctx.userId) {
      throw new AuthorizationError("You cannot modify your own organization role.", 403);
    }
    if ((target.role === "admin" || parsed.data.role === "admin") && ctx.role !== "owner") {
      throw new AuthorizationError(
        "Only the organization owner can promote or demote admins.",
        403
      );
    }

    await auth.api.updateMemberRole({
      body: {
        memberId: target.id,
        role: parsed.data.role,
        organizationId: ctx.orgId,
      },
      headers: await headers(),
    });

    updateTag(`settings:${ctx.tenantKey}`);
    return { ok: true, data: { memberId: target.id, role: parsed.data.role } };
  } catch (error) {
    return mapActionError(error);
  }
}

export async function createEvalCaseAction(
  rawInput: z.infer<typeof createEvalCaseSchema>
): Promise<ActionResult<CustomEvalCaseDto>> {
  const parsed = createEvalCaseSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Invalid evaluation test case.",
      code: "VALIDATION_ERROR",
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    };
  }
  try {
    const ctx = await requireWorkspaceContext();
    const data = await createCustomEvalCase(ctx, parsed.data);
    updateTag(`evals:${ctx.tenantKey}`);
    return { ok: true, data };
  } catch (error) {
    return mapActionError(error);
  }
}

export async function deleteEvalCaseAction(
  rawInput: { caseId: string }
): Promise<ActionResult<{ deletedId: string }>> {
  const parsed = z.object({ caseId: z.string().uuid() }).safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Invalid eval test case ID.", code: "VALIDATION_ERROR" };
  }
  try {
    const ctx = await requireWorkspaceContext();
    const data = await deleteCustomEvalCase(ctx, parsed.data.caseId);
    updateTag(`evals:${ctx.tenantKey}`);
    return { ok: true, data };
  } catch (error) {
    return mapActionError(error);
  }
}

export async function promoteTraceToEvalAction(
  rawInput: { traceId: string }
): Promise<ActionResult<CustomEvalCaseDto>> {
  const parsed = z.object({ traceId: z.string().uuid() }).safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "Invalid trace ID.", code: "VALIDATION_ERROR" };
  }
  try {
    const ctx = await requireWorkspaceContext();
    const data = await promoteTraceToEvalCase(ctx, parsed.data.traceId);
    updateTag(`evals:${ctx.tenantKey}`);
    return { ok: true, data };
  } catch (error) {
    return mapActionError(error);
  }
}
