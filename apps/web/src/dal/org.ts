import "server-only";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { guardrailPolicies, member, orgBillingMeters, organization, session } from "@/db/schema";
import { PLAN_LIMITS } from "@/lib/polar";

export async function ensureOrgDefaults(orgId: string): Promise<void> {
  const now = new Date();
  const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

  await db
    .insert(guardrailPolicies)
    .values({
      orgId,
      sandboxId: null,
      semanticCacheEnabled: true,
      piiRedactionEnabled: true,
      loopBreakerEnabled: true,
      hitlSpendThresholdCents: 50_000,
      hitlMinConfidenceBps: 8200,
      simFailureMode: false,
    })
    .onConflictDoNothing();

  await db
    .insert(orgBillingMeters)
    .values({
      orgId,
      planSlug: "free",
      subscriptionStatus: "active",
      monthlyTraceLimit: PLAN_LIMITS.free,
      tracesUsedPeriod: 0,
      periodStart: now,
      periodEnd,
    })
    .onConflictDoNothing();
}

function slugifyOrgName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const suffix = crypto.randomBytes(3).toString("hex");
  return `${base || "spanrail-org"}-${suffix}`;
}

/**
 * Guarantees every signed-in user has at least one active organization with owner membership,
 * guardrail policy defaults, and a billing meter row.
 */
export async function ensureUserHasActiveOrganization(params: {
  userId: string;
  userName: string;
  sessionId: string;
  currentActiveOrgId: string | null | undefined;
}): Promise<{ orgId: string; orgName: string; orgSlug: string; role: string }> {
  const memberships = await db
    .select({
      orgId: organization.id,
      orgName: organization.name,
      orgSlug: organization.slug,
      role: member.role,
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, params.userId));

  if (memberships.length > 0) {
    const active =
      memberships.find((m) => m.orgId === params.currentActiveOrgId) ?? memberships[0]!;

    if (params.currentActiveOrgId !== active.orgId) {
      await db
        .update(session)
        .set({ activeOrganizationId: active.orgId, updatedAt: new Date() })
        .where(eq(session.id, params.sessionId));
    }

    await ensureOrgDefaults(active.orgId);
    return active;
  }

  const orgId = `org_${crypto.randomBytes(12).toString("hex")}`;
  const memberId = `mem_${crypto.randomBytes(12).toString("hex")}`;
  const cleanName = params.userName.trim() || "Personal";
  const orgName = `${cleanName} Workspace`;
  const orgSlug = slugifyOrgName(cleanName);

  await db.transaction(async (tx) => {
    await tx.insert(organization).values({
      id: orgId,
      name: orgName,
      slug: orgSlug,
    });

    await tx.insert(member).values({
      id: memberId,
      organizationId: orgId,
      userId: params.userId,
      role: "owner",
    });

    await tx
      .update(session)
      .set({ activeOrganizationId: orgId, updatedAt: new Date() })
      .where(eq(session.id, params.sessionId));
  });

  await ensureOrgDefaults(orgId);

  return {
    orgId,
    orgName,
    orgSlug,
    role: "owner",
  };
}