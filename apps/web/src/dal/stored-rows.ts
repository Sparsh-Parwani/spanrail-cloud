import "server-only";
import { and, asc, eq, gt, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { guardrailPolicies, hitlCheckpoints } from "@/db/schema";
import { getTenantKey, needsSealing, openValue, sealValue, type SealContext } from "@/lib/sealed-value";

const BATCH_SIZE = 200;

export interface SealSummary {
  /** Rows sealed with the current key, or that would be in a dry run. */
  sealed: number;
  /** Rows that did not open with the configured keys. They are left as they are. */
  unreadable: number;
}

interface StoredValue {
  id: string;
  orgId: string | null;
  sandboxId: string | null;
  stored: string | null;
}

async function sealColumn(
  purpose: SealContext["purpose"],
  apply: boolean,
  readBatch: (afterId: string) => Promise<StoredValue[]>,
  replace: (row: StoredValue, next: string) => Promise<unknown>
): Promise<SealSummary> {
  const summary: SealSummary = { sealed: 0, unreadable: 0 };
  let afterId = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const rows = await readBatch(afterId);
    if (rows.length === 0) return summary;
    afterId = rows.at(-1)!.id;
    for (const row of rows) {
      if (!row.stored || !needsSealing(row.stored)) continue;
      const context: SealContext = { purpose, tenantKey: getTenantKey(row), rowId: row.id };
      let next: string;
      try {
        next = sealValue(openValue(row.stored, context), context);
      } catch {
        summary.unreadable += 1;
        continue;
      }
      if (apply) await replace(row, next);
      summary.sealed += 1;
    }
  }
}

/**
 * Seals every stored signing value with the current key. Safe to stop, to repeat and to run while
 * the app is in use: a row that changed in the meantime is skipped.
 */
export async function sealStoredValues({ apply }: { apply: boolean }): Promise<{
  workspaces: SealSummary;
  requests: SealSummary;
}> {
  const workspaces = await sealColumn(
    "workspace-signing",
    apply,
    (afterId) =>
      db
        .select({
          id: guardrailPolicies.id,
          orgId: guardrailPolicies.orgId,
          sandboxId: guardrailPolicies.sandboxId,
          stored: guardrailPolicies.webhookSigningSecret,
        })
        .from(guardrailPolicies)
        .where(and(gt(guardrailPolicies.id, afterId), isNotNull(guardrailPolicies.webhookSigningSecret)))
        .orderBy(asc(guardrailPolicies.id))
        .limit(BATCH_SIZE),
    (row, next) =>
      db
        .update(guardrailPolicies)
        .set({ webhookSigningSecret: next })
        .where(and(eq(guardrailPolicies.id, row.id), eq(guardrailPolicies.webhookSigningSecret, row.stored!)))
  );
  const requests = await sealColumn(
    "request-signing",
    apply,
    (afterId) =>
      db
        .select({
          id: hitlCheckpoints.id,
          orgId: hitlCheckpoints.orgId,
          sandboxId: hitlCheckpoints.sandboxId,
          stored: hitlCheckpoints.callbackSecret,
        })
        .from(hitlCheckpoints)
        .where(and(gt(hitlCheckpoints.id, afterId), isNotNull(hitlCheckpoints.callbackSecret)))
        .orderBy(asc(hitlCheckpoints.id))
        .limit(BATCH_SIZE),
    (row, next) =>
      db
        .update(hitlCheckpoints)
        .set({ callbackSecret: next })
        .where(and(eq(hitlCheckpoints.id, row.id), eq(hitlCheckpoints.callbackSecret, row.stored!)))
  );
  return { workspaces, requests };
}

/** Closes the traces of SDK requests that were decided before decisions did so themselves. */
export async function settleDecidedRequests({ apply }: { apply: boolean }): Promise<number> {
  const decided = sql`FROM hitl_checkpoints c
    WHERE c.source_kind = 'sdk' AND c.span_id IS NOT NULL AND c.state <> 'PENDING_APPROVAL'`;
  const status = sql`CASE WHEN c.state IN ('APPROVED','EDITED_APPROVED') THEN 'ok' ELSE 'blocked' END`;
  if (!apply) {
    const result = await db.execute<{ count: number }>(sql`SELECT count(*)::int AS count ${decided}
      AND EXISTS (SELECT 1 FROM traces t WHERE t.id = c.trace_id AND t.status = 'pending_approval' AND NOT t.is_fixture_base)`);
    return result.rows[0]?.count ?? 0;
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`UPDATE spans s SET status = ${status} ${decided}
      AND s.id = c.span_id AND s.status = 'pending_approval'`);
    const result = await tx.execute(sql`UPDATE traces t SET status = ${status} ${decided}
      AND t.id = c.trace_id AND t.status = 'pending_approval' AND NOT t.is_fixture_base`);
    return result.rowCount ?? 0;
  });
}
