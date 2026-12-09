import "server-only";
import crypto from "node:crypto";
import { createPolarCore, type PolarCore } from "@polar-sh/sdk/2026-10";
import { ingestEvents } from "@polar-sh/sdk/2026-10/services/events";
import { eq, sql } from "drizzle-orm";
import { revalidateTag } from "next/cache";
import { db } from "@/db";
import { billingWebhookEvents, orgBillingMeters, organization } from "@/db/schema";

export type PlanSlug = "free" | "pro" | "scale";

export const PLAN_LIMITS: Record<PlanSlug, number> = {
  free: 10_000,
  pro: 250_000,
  scale: 1_000_000,
};

export function isPolarConfigured(): boolean {
  const token = process.env.POLAR_ACCESS_TOKEN?.trim() ?? "";
  return token.length > 10 && !token.includes("replace_me");
}

export function getPolarWebhookSecret(): string {
  const secret = process.env.POLAR_WEBHOOK_SECRET?.trim() ?? "";
  if (secret.length > 8 && !secret.includes("replace_me")) {
    return secret;
  }
  return "polar_whs_local_unconfigured_placeholder";
}

export function getPolarProducts(): Array<{ productId: string; slug: "pro" | "scale" }> {
  const products: Array<{ productId: string; slug: "pro" | "scale" }> = [];
  const proId = process.env.POLAR_PRO_PRODUCT_ID?.trim();
  const scaleId = process.env.POLAR_SCALE_PRODUCT_ID?.trim();
  if (proId && proId.length > 0) {
    products.push({ productId: proId, slug: "pro" });
  }
  if (scaleId && scaleId.length > 0) {
    products.push({ productId: scaleId, slug: "scale" });
  }
  return products;
}

const polarEnvironment =
  process.env.POLAR_ENVIRONMENT === "production" ? "production" : "sandbox";

export const polarClient: PolarCore = createPolarCore({
  accessToken: process.env.POLAR_ACCESS_TOKEN?.trim() || "polar_oat_unconfigured_placeholder",
  environment: polarEnvironment,
});

/**
 * Non-blocking metered usage reporter called inside Next.js after().
 * Never throws into trace ingestion if Polar sandbox is unreachable or unconfigured.
 */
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
    await ingestEvents(polarClient)({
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
    console.warn("[polar] Non-blocking usage ingest skipped:", error instanceof Error ? error.message : error);
    return { sent: false, reason: "polar_request_failed" };
  }
}

export function mapProductIdToPlan(productId: string | null | undefined): PlanSlug {
  if (!productId) return "free";
  if (productId === process.env.POLAR_SCALE_PRODUCT_ID) return "scale";
  if (productId === process.env.POLAR_PRO_PRODUCT_ID) return "pro";
  return "pro";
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
 * Single production idempotency transaction shared by live Polar webhooks
 * (/api/auth/polar/webhooks) and the Admin/Sandbox Idempotency Replay Test.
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
    pickString(metadataRec, "referenceId") ??
    pickString(metadataRec, "reference_id") ??
    pickString(metadataRec, "orgId") ??
    pickString(metadataRec, "org_id") ??
    null;

  const productId =
    pickString(dataRec, "product_id") ??
    pickString(asRecord(dataRec?.product), "id") ??
    null;

  const customerId =
    pickString(dataRec, "customer_id") ?? pickString(customerRec, "id") ?? null;

  const subscriptionId =
    input.eventType.startsWith("subscription.")
      ? pickString(dataRec, "id")
      : pickString(dataRec, "subscription_id");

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

    if (!resolvedOrgId) {
      await tx
        .update(billingWebhookEvents)
        .set({ status: "ignored", errorMessage: "No organization referenceId in payload" })
        .where(eq(billingWebhookEvents.webhookId, input.webhookId));

      return {
        outcome: "ignored",
        webhookId: input.webhookId,
        orgId: null,
        quotaDelta: 0,
      };
    }

    const [orgRow] = await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, resolvedOrgId))
      .limit(1);

    if (!orgRow) {
      await tx
        .update(billingWebhookEvents)
        .set({ status: "ignored", errorMessage: "Reference org does not exist (sandbox or unknown)" })
        .where(eq(billingWebhookEvents.webhookId, input.webhookId));

      return {
        outcome: "processed",
        webhookId: input.webhookId,
        orgId: resolvedOrgId,
        quotaDelta: 0,
      };
    }

    const now = new Date();
    const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    const [existingMeter] = await tx
      .select()
      .from(orgBillingMeters)
      .where(eq(orgBillingMeters.orgId, resolvedOrgId))
      .limit(1);

    const previousLimit = existingMeter?.monthlyTraceLimit ?? PLAN_LIMITS.free;

    if (
      input.eventType === "subscription.active" ||
      input.eventType === "subscription.created" ||
      input.eventType === "subscription.updated" ||
      input.eventType === "order.paid"
    ) {
      const targetPlan = mapProductIdToPlan(productId);
      const nextLimit = PLAN_LIMITS[targetPlan];

      await tx
        .insert(orgBillingMeters)
        .values({
          orgId: resolvedOrgId,
          planSlug: targetPlan,
          polarCustomerId: customerId,
          polarSubscriptionId: subscriptionId,
          subscriptionStatus: "active",
          monthlyTraceLimit: nextLimit,
          tracesUsedPeriod: existingMeter?.tracesUsedPeriod ?? 0,
          periodStart: existingMeter?.periodStart ?? now,
          periodEnd: existingMeter?.periodEnd ?? periodEnd,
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
      const nextStatus = input.eventType === "subscription.revoked" ? "canceled" : "canceled";
      const nextLimit = PLAN_LIMITS.free;

      await tx
        .update(orgBillingMeters)
        .set({
          planSlug: "free",
          subscriptionStatus: nextStatus,
          monthlyTraceLimit: nextLimit,
          updatedAt: sql`now()`,
        })
        .where(eq(orgBillingMeters.orgId, resolvedOrgId));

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
      // Safe no-op outside a Next.js request context (e.g., Vitest)
    }
  }

  return result;
}