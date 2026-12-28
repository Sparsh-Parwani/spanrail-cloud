import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import type { OrgWorkspaceContext } from "@/dal/context";
import { ensureOrgDefaults } from "@/dal/org";
import { db, getPool } from "@/db";
import { member, organization, user } from "@/db/schema";
import { auth } from "@/lib/auth";

const orgIds: string[] = [];

export async function createWorkspace(): Promise<OrgWorkspaceContext> {
  const orgId = `test_${crypto.randomUUID()}`;
  orgIds.push(orgId);
  await db.insert(organization).values({ id: orgId, name: "Sparsh Parwani test", slug: orgId });
  await ensureOrgDefaults(orgId);
  await db.insert(user).values({ id: orgId, name: "Sparsh Parwani", email: `${orgId}@example.test` });
  await db.insert(member).values({ id: orgId, organizationId: orgId, userId: orgId, role: "owner" });
  return {
    kind: "org",
    orgId,
    tenantKey: `org:${orgId}`,
    orgName: "Test",
    orgSlug: orgId,
    role: "admin",
    userId: orgId,
    userEmail: `${orgId}@example.test`,
    userName: "Sparsh Parwani",
  };
}

export async function createApiKey(ctx: OrgWorkspaceContext): Promise<string> {
  const created = await auth.api.createApiKey({
    body: { name: "integration", organizationId: ctx.orgId, userId: ctx.userId, prefix: "sr_live_" },
  });
  return created.key;
}

export function apiRequest(path: string, init: { key?: string; body?: unknown; headers?: Record<string, string>; method?: string } = {}) {
  return new NextRequest(`http://127.0.0.1:3000${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      ...(init.key ? { authorization: `Bearer ${init.key}` } : {}),
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...init.headers,
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

export const approvalBody = (extra: Record<string, unknown> = {}) => ({
  agentName: "refund-agent",
  toolName: "issue_refund",
  riskReason: "Refund is over the limit",
  proposedPayload: { order_id: "ORD-88412", amount_cents: 142_000 },
  ...extra,
});

export async function cleanUp() {
  for (const orgId of orgIds) {
    await db.delete(organization).where(eq(organization.id, orgId));
    await db.delete(user).where(eq(user.id, orgId));
  }
  await getPool().end();
}
