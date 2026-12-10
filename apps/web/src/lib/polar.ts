import "server-only";
import crypto from "node:crypto";
import { createPolar, createPolarCore, type PolarCore } from "@polar-sh/sdk/2026-10";
import { ingestEvents } from "@polar-sh/sdk/2026-10/services/events";
import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidateTag } from "next/cache";
import { db } from "@/db";
import { billingWebhookEvents, member, orgBillingMeters, organization } from "@/db/schema";
import { getAppBaseUrl } from "@/lib/env";

export type PlanSlug = "free" | "pro" | "scale";

export const PLAN_LIMITS: Record<PlanSlug, number> = {
  free: 10_000,
  pro: 250_000,
  scale: 1_000_000,
};

export function isPolarConfigured(): boolean {
  const token = process.env.POLAR_ACCESS_TOKEN?.trim() ?? "";
  return (
    token.length > 10 &&
    !token.includes("replace_me") &&
    !token.includes("unconfigured_placeholder")
  );
}

const polarEnvironment =
  process.env.POLAR_ENVIRONMENT === "production" ? "production" : "sandbox";

let cachedPolarCore: PolarCore | null = null;
let cachedPolarSdk: ReturnType<typeof createPolar> | null = null;

export function getPolarCore(): PolarCore {
  if (!cachedPolarCore) {
    cachedPolarCore = createPolarCore({
      accessToken: isPolarConfigured() ? process.env.POLAR_ACCESS_TOKEN!.trim() : "",
      environment: polarEnvironment,
    });
  }
  return cachedPolarCore;
}

function getPolarSdk() {
  if (!isPolarConfigured()) {
    throw new Error("Polar.sh is not configured on this server.");
  }
  if (!cachedPolarSdk) {
    cachedPolarSdk = createPolar({
      accessToken: process.env.POLAR_ACCESS_TOKEN!.trim(),
      environment: polarEnvironment,
    });
  }
  return cachedPolarSdk;
}

export function getProductIdForPlan(slug: "pro" | "scale"): string | null {
  const raw =
    slug === "scale"
      ? process.env.POLAR_SCALE_PRODUCT_ID?.trim()
      : process.env.POLAR_PRO_PRODUCT_ID?.trim();
  if (!raw || raw.startsWith("00000000-0000-0000-0000-")) {
    return null;
  }
  return raw;
}

/**
 * Server-verified Polar Checkout Session creation (closes client reference_id takeover).
 * Must ONLY be called after assertCapability(ctx, "billing:manage").
 */
export async function createVerifiedOrgCheckoutSession(params: {
  slug: "pro" | "scale";
  orgId: string;
  userId: string;
  userEmail: string;
}): Promise<{ checkoutUrl: string }> {
  const productId = getProductIdForPlan(params.slug);
  if (!productId) {
    throw new Error(`Polar product ID for '${params.slug}' is not configured.`);
  }

  const sdk = getPolarSdk();
  const baseUrl = getAppBaseUrl();
  const checkoutSession = await sdk.checkouts.create({
    products: [productId],
    external_customer_id: params.userId,
    customer_email: params.userEmail,
    success_url: `${baseUrl}/billing?checkout_id={CHECKOUT_ID}`,
    return_url: `${baseUrl}/billing`,
    metadata: {
      orgId: params.orgId,
      referenceId: params.orgId,
      initiatedByUserId: params.userId,
    },
  });

  if (!checkoutSession?.url) {
    throw new Error("Polar did not return a checkout redirect URL.");
  }
  return { checkoutUrl: checkoutSession.url };
}

export async function ingestPolarTraceEvent(params: {
  externalCustomerId: string;
  orgId: string;
  traceCount: number;
  serviceName: string;
}): Promise<{ sent: boolean; reason?: string }> {
  if (!isPolarConfigured()) {
    return { sent: false, reason: "polar_not_configured" };
  }
  try {
    await ingestEvents(getPolarCore())({
      events: [
        {
          name: "spanrail.trace_ingested",
          external_customer_id: params.externalCustomerId,
          metadata: {
            org_id: params.orgId,
            trace_count: params.traceCount,
            service_name: params.serviceName,
          },
        },
      ],
    });
    return { sent: true };
  } catch (error) {
    console.warn(
      "[polar] Non-blocking usage ingest skipped:",
      error instanceof Error ? error.message : "request_failed"
    );
    return { sent: false, reason: "polar_request_failed" };
  }
}

/**
 * Strictly maps configured Polar product IDs only — NEVER defaults unrecognized IDs to "pro".
 */
export function mapProductIdToPlan(productId: string | null | undefined): PlanSlug | null {
  if (!productId || productId.trim().length === 0) return null;
  const scaleId = process.env.POLAR_SCALE_PRODUCT_ID?.trim();
  const proId = process.env.POLAR_PRO_PRODUCT_ID?.trim();
  if (scaleId && productId === scaleId) return "scale";
  if (proId && productId === proId) return "pro";
  return null;
}

export interface PolarWebhookProcessInput {
  webhookId: string;
  eventType: string;
  payload: Record<string, unknown>;
  orgIdHint?: string | null;
  revalidate?: boolean;
}

export interface PolarWebhookProcessResult {
  outcome: "processed" | "deduplicated" | "ignored";
  webhookId: string;
  orgId: string | null;
  planSlug?: PlanSlug;
  quotaDelta: number;
  reason?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickString(obj: Record<string, unknown> | null, key: string): string | null {
  if (!obj) return null;
  const val = obj[key];
  return typeof val === "string" && val.length > 0 ? val : null;
}

function parseOptionalDate(raw: string | null): Date | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

export function deriveWebhookIdFromPayload(eventType: string, data: unknown): string {
  const rec = asRecord(data);
  const entityId = pickString(rec, "id") ?? "unknown";
  const modifiedAt =
    pickString(rec, "modified_at") ??
    pickString(rec, "updated_at") ??
    pickString(rec, "created_at") ??
    crypto
      .createHash("sha256")
      .update(JSON.stringify(data ?? {}))
      .digest("hex")
      .slice(0, 16);
  return `polar:${eventType}:${entityId}:${modifiedAt}`;
}

/**
 * Single transactional webhook processor shared by live Polar webhooks and the Idempotency Replay Test.
 * Enforces:
 * 1. Atomic Postgres uniqueness on webhook_id (zero duplicate quota mutations)
 * 2. Strict payer-to-org admin/owner authorization check (blocks cross-tenant billing takeover)
 * 3. Strict product_id allowlist (unrecognized product_id -> ignored)
 * 4. Subscription ID match before cancellation/revocation downgrade
 * 5. Automatic traces_used_period reset when a new billing period begins
 */
export async function processPolarWebhookIdempotently(
  input: PolarWebhookProcessInput
): Promise<PolarWebhookProcessResult> {
  const payloadHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(input.payload))
    .digest("hex");

  const dataRec = asRecord(input.payload.data) ?? input.payload;
  const metadataRec = asRecord(dataRec?.metadata);
  const customerRec = asRecord(dataRec?.customer);

  const resolvedOrgId =
    input.orgIdHint ??
    pickString(metadataRec, "orgId") ??
    pickString(metadataRec, "org_id") ??
    pickString(metadataRec, "referenceId") ??
    pickString(metadataRec, "reference_id") ??
    null;

  const productId =
    pickString(dataRec, "product_id") ??
    pickString(asRecord(dataRec?.product), "id") ??
    null;

  const customerId =
    pickString(dataRec, "customer_id") ?? pickString(customerRec, "id") ?? null;

  const externalCustomerId =
    pickString(customerRec, "external_id") ??
    pickString(customerRec, "externalId") ??
    pickString(dataRec, "external_customer_id") ??
    pickString(metadataRec, "initiatedByUserId") ??
    null;

  const subscriptionId =
    input.eventType.startsWith("subscription.")
      ? pickString(dataRec, "id")
      : pickString(dataRec, "subscription_id");

  const payloadPeriodStart = parseOptionalDate(
    pickString(dataRec, "current_period_start")
  );
  const payloadPeriodEnd = parseOptionalDate(
    pickString(dataRec, "current_period_end")
  );

  const result = await db.transaction(async (tx): Promise<PolarWebhookProcessResult> => {
    const inserted = await tx
      .insert(billingWebhookEvents)
      .values({
        provider: "polar",
        webhookId: input.webhookId,
        eventType: input.eventType,
        orgId: resolvedOrgId,
        status: "processed",
        payloadHash,
        processedAt: new Date(),
      })
      .onConflictDoNothing({ target: billingWebhookEvents.webhookId })
      .returning({ id: billingWebhookEvents.id });

    if (inserted.length === 0) {
      return {
        outcome: "deduplicated",
        webhookId: input.webhookId,
        orgId: resolvedOrgId,
        quotaDelta: 0,
      };
    }

    // Dedicated idempotency verification audit event (honestly saved as "processed" with 0 quota mutation)
    if (input.eventType === "order.replay_verification") {
      return {
        outcome: "processed",
        webhookId: input.webhookId,
        orgId: resolvedOrgId,
        quotaDelta: 0,
      };
    }

    const markIgnored = async (reason: string): Promise<PolarWebhookProcessResult> => {
      await tx
        .update(billingWebhookEvents)
        .set({ status: "ignored", errorMessage: reason })
        .where(eq(billingWebhookEvents.webhookId, input.webhookId));
      return {
        outcome: "ignored",
        webhookId: input.webhookId,
        orgId: resolvedOrgId,
        quotaDelta: 0,
        reason,
      };
    };

    if (!resolvedOrgId) {
      return markIgnored("No organization referenceId in payload");
    }

    const [orgRow] = await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, resolvedOrgId))
      .limit(1);

    if (!orgRow) {
      return markIgnored("Target organization does not exist");
    }

    const [existingMeter] = await tx
      .select()
      .from(orgBillingMeters)
      .where(eq(orgBillingMeters.orgId, resolvedOrgId))
      .limit(1);

    // Verify payer owns/admins resolvedOrgId OR matches existing org Polar customer ID
    const matchesExistingCustomer = Boolean(
      customerId &&
        existingMeter?.polarCustomerId &&
        existingMeter.polarCustomerId === customerId
    );

    let payerIsOrgAdmin = matchesExistingCustomer;
    if (!payerIsOrgAdmin && externalCustomerId) {
      const [adminMember] = await tx
        .select({ id: member.id })
        .from(member)
        .where(
          and(
            eq(member.organizationId, resolvedOrgId),
            eq(member.userId, externalCustomerId),
            inArray(member.role, ["owner", "admin"])
          )
        )
        .limit(1);
      payerIsOrgAdmin = Boolean(adminMember);
    }

    if (!payerIsOrgAdmin) {
      return markIgnored("Unauthorized payer: customer is not an owner or admin of target org");
    }

    const now = new Date();
    const defaultPeriodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const previousLimit = existingMeter?.monthlyTraceLimit ?? PLAN_LIMITS.free;

    if (
      input.eventType === "subscription.active" ||
      input.eventType === "subscription.created" ||
      input.eventType === "subscription.updated" ||
      input.eventType === "order.paid"
    ) {
      const targetPlan = mapProductIdToPlan(productId);
      if (!targetPlan) {
        return markIgnored(`Unrecognized Polar product_id: ${productId ?? "missing"}`);
      }

      const nextLimit = PLAN_LIMITS[targetPlan];
      const nextPeriodStart = payloadPeriodStart ?? existingMeter?.periodStart ?? now;
      const nextPeriodEnd = payloadPeriodEnd ?? existingMeter?.periodEnd ?? defaultPeriodEnd;

      const isNewBillingCycle =
        input.eventType === "order.paid" ||
        (existingMeter !== undefined &&
          (existingMeter.periodEnd.getTime() <= now.getTime() ||
            (payloadPeriodStart !== null &&
              payloadPeriodStart.getTime() > existingMeter.periodStart.getTime())));

      const nextTracesUsed = isNewBillingCycle ? 0 : (existingMeter?.tracesUsedPeriod ?? 0);

      await tx
        .insert(orgBillingMeters)
        .values({
          orgId: resolvedOrgId,
          planSlug: targetPlan,
          polarCustomerId: customerId,
          polarSubscriptionId: subscriptionId,
          subscriptionStatus: "active",
          monthlyTraceLimit: nextLimit,
          tracesUsedPeriod: nextTracesUsed,
          periodStart: nextPeriodStart,
          periodEnd: nextPeriodEnd,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: orgBillingMeters.orgId,
          set: {
            planSlug: targetPlan,
            polarCustomerId: customerId ?? existingMeter?.polarCustomerId ?? null,
            polarSubscriptionId: subscriptionId ?? existingMeter?.polarSubscriptionId ?? null,
            subscriptionStatus: "active",
            monthlyTraceLimit: nextLimit,
            tracesUsedPeriod: nextTracesUsed,
            periodStart: nextPeriodStart,
            periodEnd: nextPeriodEnd,
            updatedAt: now,
          },
        });

      return {
        outcome: "processed",
        webhookId: input.webhookId,
        orgId: resolvedOrgId,
        planSlug: targetPlan,
        quotaDelta: nextLimit - previousLimit,
      };
    }

    if (
      input.eventType === "subscription.canceled" ||
      input.eventType === "subscription.revoked"
    ) {
      if (
        !existingMeter?.polarSubscriptionId ||
        !subscriptionId ||
        existingMeter.polarSubscriptionId !== subscriptionId
      ) {
        return markIgnored(
          "Subscription cancellation ignored: subscription_id does not match active org subscription"
        );
      }

      const nextLimit = PLAN_LIMITS.free;

      await tx
        .update(orgBillingMeters)
        .set({
          planSlug: "free",
          subscriptionStatus: "canceled",
          monthlyTraceLimit: nextLimit,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(orgBillingMeters.orgId, resolvedOrgId),
            eq(orgBillingMeters.polarSubscriptionId, subscriptionId)
          )
        );

      return {
        outcome: "processed",
        webhookId: input.webhookId,
        orgId: resolvedOrgId,
        planSlug: "free",
        quotaDelta: nextLimit - previousLimit,
      };
    }

    return {
      outcome: "processed",
      webhookId: input.webhookId,
      orgId: resolvedOrgId,
      quotaDelta: 0,
    };
  });

  if (input.revalidate !== false && result.orgId && result.outcome === "processed") {
    try {
      revalidateTag(`billing:${result.orgId}`, { expire: 0 });
    } catch {
      // Safe no-op outside a Next.js request context
    }
  }

  return result;
}