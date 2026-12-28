import "server-only";
import crypto from "node:crypto";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { z } from "zod";
import { assertCapability, AuthorizationError, type WorkspaceContext } from "@/dal/context";
import {
  getTenantPolicy,
  incrementSandboxWriteCount,
  SimulatedFailureError,
} from "@/dal/traces";
import { db } from "@/db";
import {
  apikey,
  billingWebhookEvents,
  guardrailPolicies,
  member,
  orgBillingMeters,
  sandboxTenants,
  user,
} from "@/db/schema";
import type { GuardrailPolicyConfig } from "@/lib/guardrails";
import { PLAN_LIMITS } from "@/lib/polar";

export function generateWebhookSigningSecret(): string {
  return `whsec_${crypto.randomBytes(24).toString("hex")}`;
}

export async function ensureTenantWebhookSigningSecret(
  ctx:
    | { kind: "org"; orgId: string }
    | { kind: "sandbox"; sandboxId: string }
    | { kind: "readonly_preview" }
): Promise<string> {
  if (ctx.kind === "readonly_preview") {
    return "whsec_preview_readonly_placeholder";
  }

  const tenantFilter =
    ctx.kind === "org"
      ? eq(guardrailPolicies.orgId, ctx.orgId)
      : eq(guardrailPolicies.sandboxId, ctx.sandboxId);

  const nextSecret = generateWebhookSigningSecret();
  await db.insert(guardrailPolicies).values({
    orgId: ctx.kind === "org" ? ctx.orgId : null,
    sandboxId: ctx.kind === "sandbox" ? ctx.sandboxId : null,
    webhookSigningSecret: nextSecret,
  }).onConflictDoNothing();
  await db.update(guardrailPolicies).set({ webhookSigningSecret: nextSecret, updatedAt: new Date() })
    .where(and(tenantFilter, sql`${guardrailPolicies.webhookSigningSecret} IS NULL`));
  const [committed] = await db.select({ secret: guardrailPolicies.webhookSigningSecret })
    .from(guardrailPolicies).where(tenantFilter).limit(1);
  if (!committed?.secret) throw new Error("Webhook secret initialization failed.");
  return committed.secret;
}

export async function rotateTenantWebhookSigningSecret(
  ctx: WorkspaceContext
): Promise<string> {
  assertCapability(ctx, "policy:update");
  if (ctx.kind === "readonly_preview") {
    throw new AuthorizationError("Read-only preview cannot rotate webhook secrets.", 403);
  }
  if (ctx.kind === "sandbox") {
    await incrementSandboxWriteCount(ctx.sandboxId, 1);
  }

  const nextSecret = generateWebhookSigningSecret();
  const tenantFilter =
    ctx.kind === "org"
      ? eq(guardrailPolicies.orgId, ctx.orgId)
      : eq(guardrailPolicies.sandboxId, ctx.sandboxId);

  const updated = await db
    .update(guardrailPolicies)
    .set({ webhookSigningSecret: nextSecret, updatedAt: new Date() })
    .where(tenantFilter)
    .returning({ id: guardrailPolicies.id });

  if (updated.length === 0) {
    await db
      .insert(guardrailPolicies)
      .values({
        orgId: ctx.kind === "org" ? ctx.orgId : null,
        sandboxId: ctx.kind === "sandbox" ? ctx.sandboxId : null,
        webhookSigningSecret: nextSecret,
      })
      .onConflictDoNothing();
  }

  const [committed] = await db.select({ secret: guardrailPolicies.webhookSigningSecret })
    .from(guardrailPolicies).where(tenantFilter).limit(1);
  if (!committed?.secret) throw new Error("Webhook secret rotation failed.");
  return committed.secret;
}

export const updatePolicyPatchSchema = z.object({
  semanticCacheEnabled: z.boolean().optional(),
  piiRedactionEnabled: z.boolean().optional(),
  loopBreakerEnabled: z.boolean().optional(),
  hitlSpendThresholdCents: z.number().int().min(0).max(10_000_000).optional(),
  hitlMinConfidenceBps: z.number().int().min(0).max(10_000).optional(),
  simFailureMode: z.boolean().optional(),
});

export type UpdatePolicyPatch = z.infer<typeof updatePolicyPatchSchema>;

export async function updateTenantPolicy(
  ctx: WorkspaceContext,
  patch: UpdatePolicyPatch
): Promise<GuardrailPolicyConfig> {
  assertCapability(ctx, "policy:update");
  if (ctx.kind === "readonly_preview") {
    throw new AuthorizationError("Read-only preview cannot update policies.", 403);
  }

  const current = await getTenantPolicy(ctx);
  const isTogglingSimModeOnly =
    typeof patch.simFailureMode === "boolean" &&
    patch.semanticCacheEnabled === undefined &&
    patch.piiRedactionEnabled === undefined &&
    patch.loopBreakerEnabled === undefined &&
    patch.hitlSpendThresholdCents === undefined &&
    patch.hitlMinConfidenceBps === undefined;

  if (current.simFailureMode && !isTogglingSimModeOnly) {
    await new Promise((resolve) => setTimeout(resolve, 220));
    throw new SimulatedFailureError();
  }

  if (ctx.kind === "sandbox") {
    await incrementSandboxWriteCount(ctx.sandboxId, 1);
  }

  const nextValues: GuardrailPolicyConfig = {
    semanticCacheEnabled: patch.semanticCacheEnabled ?? current.semanticCacheEnabled,
    piiRedactionEnabled: patch.piiRedactionEnabled ?? current.piiRedactionEnabled,
    loopBreakerEnabled: patch.loopBreakerEnabled ?? current.loopBreakerEnabled,
    hitlSpendThresholdCents: patch.hitlSpendThresholdCents ?? current.hitlSpendThresholdCents,
    hitlMinConfidenceBps: patch.hitlMinConfidenceBps ?? current.hitlMinConfidenceBps,
    simFailureMode: patch.simFailureMode ?? current.simFailureMode,
  };

  const now = new Date();

  if (ctx.kind === "org") {
    const updated = await db
      .update(guardrailPolicies)
      .set({
        ...nextValues,
        updatedAt: now,
      })
      .where(eq(guardrailPolicies.orgId, ctx.orgId))
      .returning({ id: guardrailPolicies.id });

    if (updated.length === 0) {
      await db
        .insert(guardrailPolicies)
        .values({
          orgId: ctx.orgId,
          sandboxId: null,
          ...nextValues,
          webhookSigningSecret: generateWebhookSigningSecret(),
          updatedAt: now,
        })
        .onConflictDoNothing();
    }
  } else {
    const updated = await db
      .update(guardrailPolicies)
      .set({
        ...nextValues,
        updatedAt: now,
      })
      .where(eq(guardrailPolicies.sandboxId, ctx.sandboxId))
      .returning({ id: guardrailPolicies.id });

    if (updated.length === 0) {
      await db
        .insert(guardrailPolicies)
        .values({
          orgId: null,
          sandboxId: ctx.sandboxId,
          ...nextValues,
          webhookSigningSecret: generateWebhookSigningSecret(),
          updatedAt: now,
        })
        .onConflictDoNothing();
    }

    if (typeof patch.simFailureMode === "boolean") {
      await db
        .update(sandboxTenants)
        .set({ simFailureMode: patch.simFailureMode })
        .where(eq(sandboxTenants.id, ctx.sandboxId));
    }
  }

  return nextValues;
}

export async function getBillingSnapshot(ctx: WorkspaceContext) {
  assertCapability(ctx, "billing:read");

  if (ctx.kind === "readonly_preview") {
    const now = new Date();
    return {
      mode: "sandbox" as const,
      planSlug: "free",
      subscriptionStatus: "active",
      monthlyTraceLimit: 250,
      tracesUsedPeriod: 0,
      periodStart: now.toISOString(),
      periodEnd: new Date(now.getTime() + 24 * 3600_000).toISOString(),
      webhookEvents: [],
    };
  }

  if (ctx.kind === "org") {
    const [meter] = await db
      .select()
      .from(orgBillingMeters)
      .where(eq(orgBillingMeters.orgId, ctx.orgId))
      .limit(1);

    const events = await db
      .select()
      .from(billingWebhookEvents)
      .where(eq(billingWebhookEvents.orgId, ctx.orgId))
      .orderBy(desc(billingWebhookEvents.receivedAt))
      .limit(25);

    const now = new Date();
    return {
      mode: "org" as const,
      planSlug: meter?.planSlug ?? "free",
      subscriptionStatus: meter?.subscriptionStatus ?? "active",
      monthlyTraceLimit: meter?.monthlyTraceLimit ?? PLAN_LIMITS.free,
      tracesUsedPeriod: meter?.tracesUsedPeriod ?? 0,
      periodStart: (meter?.periodStart ?? now).toISOString(),
      periodEnd: (meter?.periodEnd ?? new Date(now.getTime() + 30 * 86400_000)).toISOString(),
      webhookEvents: events.map((e) => ({
        id: e.id,
        provider: e.provider,
        webhookId: e.webhookId,
        eventType: e.eventType,
        status: e.status,
        payloadHash: e.payloadHash,
        errorMessage: e.errorMessage,
        receivedAt: e.receivedAt.toISOString(),
        processedAt: e.processedAt ? e.processedAt.toISOString() : null,
      })),
    };
  }

  const sandboxAuditRef = `sandbox:${ctx.sandboxId}`;
  const events = await db
    .select()
    .from(billingWebhookEvents)
    .where(or(eq(billingWebhookEvents.orgId, sandboxAuditRef)))
    .orderBy(desc(billingWebhookEvents.receivedAt))
    .limit(25);

  const now = new Date();
  return {
    mode: "sandbox" as const,
    planSlug: "free",
    subscriptionStatus: "active",
    monthlyTraceLimit: 250,
    tracesUsedPeriod: ctx.writeCount,
    periodStart: now.toISOString(),
    periodEnd: ctx.expiresAt.toISOString(),
    webhookEvents: events.map((e) => ({
      id: e.id,
      provider: e.provider,
      webhookId: e.webhookId,
      eventType: e.eventType,
      status: e.status,
      payloadHash: e.payloadHash,
      errorMessage: e.errorMessage,
      receivedAt: e.receivedAt.toISOString(),
      processedAt: e.processedAt ? e.processedAt.toISOString() : null,
    })),
  };
}

export async function listOrgMembersAndKeys(ctx: WorkspaceContext): Promise<{
  webhookSigningSecret: string | null;
  members: Array<{
    memberId: string;
    userId: string;
    name: string;
    email: string;
    role: string;
    createdAt: string;
  }>;
  apiKeys: Array<{
    id: string;
    name: string;
    maskedKey: string;
    enabled: boolean;
    requestCount: number;
    lastRequest: string | null;
    expiresAt: string | null;
    createdAt: string;
  }>;
}> {
  const canViewWebhookSecret =
    ctx.kind === "sandbox" ||
    (ctx.kind === "org" && (ctx.role === "owner" || ctx.role === "admin"));

  const webhookSigningSecret = canViewWebhookSecret
    ? await ensureTenantWebhookSigningSecret(ctx)
    : null;

  if (ctx.kind !== "org") {
    return {
      webhookSigningSecret,
      members: [],
      apiKeys: [],
    };
  }

  const [memberRows, keyRows] = await Promise.all([
    db
      .select({
        memberId: member.id,
        userId: user.id,
        name: user.name,
        email: user.email,
        role: member.role,
        createdAt: member.createdAt,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, ctx.orgId)),
    db
      .select({
        id: apikey.id,
        name: apikey.name,
        start: apikey.start,
        prefix: apikey.prefix,
        enabled: apikey.enabled,
        requestCount: apikey.requestCount,
        lastRequest: apikey.lastRequest,
        expiresAt: apikey.expiresAt,
        createdAt: apikey.createdAt,
      })
      .from(apikey)
      .where(eq(apikey.referenceId, ctx.orgId))
      .orderBy(desc(apikey.createdAt)),
  ]);

  return {
    webhookSigningSecret,
    members: memberRows.map((m) => ({
      memberId: m.memberId,
      userId: m.userId,
      name: m.name,
      email: m.email,
      role: m.role,
      createdAt: m.createdAt.toISOString(),
    })),
    apiKeys: keyRows.map((k) => ({
      id: k.id,
      name: k.name ?? "Unnamed key",
      maskedKey: `${k.prefix ?? "sr_live_"}${k.start ?? "****"}...`,
      enabled: k.enabled,
      requestCount: k.requestCount,
      lastRequest: k.lastRequest ? k.lastRequest.toISOString() : null,
      expiresAt: k.expiresAt ? k.expiresAt.toISOString() : null,
      createdAt: k.createdAt.toISOString(),
    })),
  };
}