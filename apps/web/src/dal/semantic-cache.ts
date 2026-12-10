import "server-only";
import crypto from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import type { OrgWorkspaceContext, SandboxWorkspaceContext } from "@/dal/context";
import { db } from "@/db";
import { semanticCacheEntries } from "@/db/schema";

export function normalizePromptForCache(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildSemanticCacheKey(params: {
  serviceName: string;
  model: string;
  promptVersion: string;
  prompt: string;
}): string {
  const normalized = normalizePromptForCache(params.prompt);
  return crypto
    .createHash("sha256")
    .update(`${params.serviceName}|${params.model}|${params.promptVersion}|${normalized}`)
    .digest("hex");
}

export async function lookupSemanticCache(
  ctx: OrgWorkspaceContext | SandboxWorkspaceContext,
  cacheKeyHash: string
): Promise<{
  id: string;
  responseJson: Record<string, unknown>;
  hitCount: number;
} | null> {
  const tenantFilter =
    ctx.kind === "org"
      ? eq(semanticCacheEntries.orgId, ctx.orgId)
      : eq(semanticCacheEntries.sandboxId, ctx.sandboxId);

  const [entry] = await db
    .select()
    .from(semanticCacheEntries)
    .where(
      and(
        tenantFilter,
        eq(semanticCacheEntries.cacheKeyHash, cacheKeyHash),
        gt(semanticCacheEntries.expiresAt, new Date())
      )
    )
    .limit(1);

  if (!entry) return null;

  await db
    .update(semanticCacheEntries)
    .set({
      hitCount: sql`${semanticCacheEntries.hitCount} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(semanticCacheEntries.id, entry.id));

  return {
    id: entry.id,
    responseJson: entry.responseJson,
    hitCount: entry.hitCount + 1,
  };
}

export async function storeSemanticCache(
  ctx: OrgWorkspaceContext | SandboxWorkspaceContext,
  params: {
    cacheKeyHash: string;
    serviceName: string;
    model: string;
    promptVersion: string;
    responseJson: Record<string, unknown>;
    savedMicrocents: number;
    ttlMinutes?: number;
  }
): Promise<void> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + (params.ttlMinutes ?? 60) * 60_000);
  const tenantFilter =
    ctx.kind === "org"
      ? eq(semanticCacheEntries.orgId, ctx.orgId)
      : eq(semanticCacheEntries.sandboxId, ctx.sandboxId);

  const updated = await db
    .update(semanticCacheEntries)
    .set({
      responseJson: params.responseJson,
      savedMicrocents: params.savedMicrocents,
      expiresAt,
      updatedAt: now,
    })
    .where(and(tenantFilter, eq(semanticCacheEntries.cacheKeyHash, params.cacheKeyHash)))
    .returning({ id: semanticCacheEntries.id });

  if (updated.length === 0) {
    await db
      .insert(semanticCacheEntries)
      .values({
        orgId: ctx.kind === "org" ? ctx.orgId : null,
        sandboxId: ctx.kind === "sandbox" ? ctx.sandboxId : null,
        cacheKeyHash: params.cacheKeyHash,
        serviceName: params.serviceName,
        model: params.model,
        promptVersion: params.promptVersion,
        responseJson: params.responseJson,
        hitCount: 0,
        savedMicrocents: params.savedMicrocents,
        expiresAt,
        updatedAt: now,
      })
      .onConflictDoNothing();
  }
}