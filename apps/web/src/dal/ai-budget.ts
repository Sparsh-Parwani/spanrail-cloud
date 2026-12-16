import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { WorkspaceContext } from "@/dal/context";
import { db } from "@/db";
import { rateLimitBuckets, sandboxTenants } from "@/db/schema";

class BudgetDenied extends Error {}

// One transaction reserves a tenant run and its maximum provider calls. A denied
// reservation rolls back both counters, including when the global pool is full.
export async function reserveAiBudget(ctx: WorkspaceContext, providerCalls: number) {
  if (ctx.kind === "readonly_preview") return { allowed: false, reason: "readonly_preview" };
  if (!Number.isInteger(providerCalls) || providerCalls < 1 || providerCalls > 200) {
    return { allowed: false, reason: "daily_server_llm_budget_reached" };
  }
  let reason = "daily_server_llm_budget_reached";
  const day = new Date().toISOString().slice(0, 10);
  const resetAt = new Date(`${day}T00:00:00.000Z`);
  resetAt.setUTCDate(resetAt.getUTCDate() + 1);
  try {
    await db.transaction(async (tx) => {
      async function reserveBucket(key: string, cost: number, limit: number) {
        const rows = await tx.insert(rateLimitBuckets).values({ key, count: cost, resetAt })
          .onConflictDoUpdate({ target: rateLimitBuckets.key,
            set: { count: sql`${rateLimitBuckets.count} + ${cost}` },
            setWhere: sql`${rateLimitBuckets.count} + ${cost} <= ${limit}`,
          }).returning({ key: rateLimitBuckets.key });
        if (!rows.length) throw new BudgetDenied();
      }
      reason = ctx.kind === "sandbox" ? "sandbox_live_llm_cap_reached" : "org_daily_server_llm_cap_reached";
      if (ctx.kind === "sandbox") {
        const rows = await tx.update(sandboxTenants).set({ liveLlmCalls: sql`${sandboxTenants.liveLlmCalls} + 1` })
          .where(and(eq(sandboxTenants.id, ctx.sandboxId), sql`${sandboxTenants.liveLlmCalls} < 5`))
          .returning({ id: sandboxTenants.id });
        if (!rows.length) throw new BudgetDenied();
      } else {
        await reserveBucket(`org_gemini_daily:${ctx.orgId}:${day}`, 1, 5);
      }
      reason = "daily_server_llm_budget_reached";
      await reserveBucket(`global_gemini_daily:${day}`, providerCalls, 200);
    });
    return { allowed: true };
  } catch (error) {
    if (error instanceof BudgetDenied) return { allowed: false, reason };
    throw error;
  }
}
