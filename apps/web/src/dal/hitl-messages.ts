import "server-only";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { after } from "next/server";
import { expireHitlCheckpoints } from "@/dal/hitl";
import { ensureTenantWebhookSigningSecret } from "@/dal/settings";
import { db } from "@/db";
import { hitlCheckpoints, hitlDeliveries } from "@/db/schema";
import { getTenantKey, openValue } from "@/lib/sealed-value";
import { sendSignedWebhook, type WebhookOutcome } from "@/lib/webhook-delivery";

/** Seconds to wait after each failed try: about 25 hours in all, then the message is given up. */
export const RETRY_DELAYS_SECONDS = [60, 300, 900, 3600, 7200, 14_400, 21_600, 43_200];
export const MAX_ATTEMPTS = RETRY_DELAYS_SECONDS.length + 1;
const BATCH_SIZE = 10;
/** A run takes at most this many messages of one workspace, so none can hold up the others. */
const PER_WORKSPACE = 2;
const MAINTENANCE_INTERVAL_MS = 30_000;

export type WebhookSender = (params: Parameters<typeof sendSignedWebhook>[0]) => Promise<WebhookOutcome>;

const DECISION_BY_STATE: Record<string, "approve" | "edit_approve" | "reject"> = {
  APPROVED: "approve",
  EDITED_APPROVED: "edit_approve",
  REJECTED: "reject",
};

type Checkpoint = typeof hitlCheckpoints.$inferSelect;
type Delivery = typeof hitlDeliveries.$inferSelect;

function buildMessage(checkpoint: Checkpoint, delivery: Delivery): Record<string, unknown> {
  return {
    event: `hitl.checkpoint.${delivery.event}`,
    deliveryId: delivery.id,
    checkpointId: checkpoint.id,
    traceId: checkpoint.traceId,
    decision: DECISION_BY_STATE[checkpoint.state] ?? null,
    state: checkpoint.state,
    editedPayload: checkpoint.editedPayload,
    decisionNote: checkpoint.decisionNote,
    decidedByLabel: checkpoint.decidedByLabel,
    decidedAt: checkpoint.decidedAt?.toISOString() ?? null,
    expiresAt: checkpoint.expiresAt?.toISOString() ?? null,
  };
}

/**
 * Takes the messages that are due and moves each one's next try forward before anything is sent.
 * Two servers never take the same message, and one that dies while sending only delays it.
 */
async function claimDueDeliveries(checkpointId?: string): Promise<Delivery[]> {
  // Everyone's first message goes before anyone's second, and organizations before demos.
  const turn = sql`(SELECT q.id FROM (
      SELECT d.id, d.next_attempt_at, c.org_id IS NULL AS demo,
        row_number() OVER (PARTITION BY c.org_id, c.sandbox_id ORDER BY d.next_attempt_at, d.id) AS place
      FROM hitl_deliveries d JOIN hitl_checkpoints c ON c.id = d.checkpoint_id
      WHERE d.status = 'pending' AND d.next_attempt_at <= statement_timestamp()
    ) q WHERE q.place <= ${PER_WORKSPACE} ORDER BY q.place, q.demo, q.next_attempt_at LIMIT ${BATCH_SIZE})`;
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: hitlDeliveries.id })
      .from(hitlDeliveries)
      .where(
        and(
          eq(hitlDeliveries.status, "pending"),
          sql`${hitlDeliveries.nextAttemptAt} <= statement_timestamp()`,
          checkpointId ? eq(hitlDeliveries.checkpointId, checkpointId) : sql`${hitlDeliveries.id} IN ${turn}`
        )
      )
      .orderBy(hitlDeliveries.nextAttemptAt)
      .limit(BATCH_SIZE)
      .for("update", { skipLocked: true });
    if (due.length === 0) return [];
    const delays = sql.raw(`(ARRAY[${RETRY_DELAYS_SECONDS.join(",")}])`);
    const last = RETRY_DELAYS_SECONDS.at(-1)!;
    return tx
      .update(hitlDeliveries)
      .set({
        attempts: sql`${hitlDeliveries.attempts} + 1`,
        lastAttemptAt: sql`clock_timestamp()`,
        nextAttemptAt: sql`clock_timestamp() + make_interval(secs => COALESCE(${delays}[${hitlDeliveries.attempts} + 1], ${last}))`,
        updatedAt: sql`clock_timestamp()`,
      })
      .where(sql`${hitlDeliveries.id} IN (${sql.join(due.map((row) => sql`${row.id}`), sql`, `)})`)
      .returning();
  });
}

async function readSigningSecret(checkpoint: Checkpoint): Promise<string> {
  if (checkpoint.callbackSecret) {
    return openValue(checkpoint.callbackSecret, {
      purpose: "request-signing",
      tenantKey: getTenantKey(checkpoint),
      rowId: checkpoint.id,
    });
  }
  return ensureTenantWebhookSigningSecret(
    checkpoint.orgId
      ? { kind: "org", orgId: checkpoint.orgId }
      : { kind: "sandbox", sandboxId: checkpoint.sandboxId! }
  );
}

async function deliver(delivery: Delivery, send: WebhookSender): Promise<void> {
  const [checkpoint] = await db
    .select()
    .from(hitlCheckpoints)
    .where(eq(hitlCheckpoints.id, delivery.checkpointId))
    .limit(1);
  if (!checkpoint?.callbackUrl) return;

  let outcome: WebhookOutcome | { result: "retry"; error: "not_sent" };
  try {
    outcome = await send({
      callbackUrl: checkpoint.callbackUrl,
      signingSecret: await readSigningSecret(checkpoint),
      payload: buildMessage(checkpoint, delivery),
      headers: { "X-Spanrail-Delivery": delivery.id },
    });
  } catch {
    outcome = { result: "retry", error: "not_sent" };
  }

  // A demo workspace belongs to an anonymous visitor, so its messages are tried once.
  const maxAttempts = checkpoint.sandboxId ? 1 : MAX_ATTEMPTS;
  const status =
    outcome.result === "delivered"
      ? "delivered"
      : outcome.result === "blocked"
        ? "blocked"
        : delivery.attempts >= maxAttempts
          ? "failed"
          : "pending";
  // Only the latest try may write its result: a slower, older one comes too late.
  const saved = await db
    .update(hitlDeliveries)
    .set({
      status,
      lastError: outcome.result === "delivered" ? null : outcome.error,
      deliveredAt: status === "delivered" ? sql`clock_timestamp()` : null,
      updatedAt: sql`clock_timestamp()`,
    })
    .where(
      and(
        eq(hitlDeliveries.id, delivery.id),
        eq(hitlDeliveries.status, "pending"),
        eq(hitlDeliveries.attempts, delivery.attempts)
      )
    )
    .returning({ id: hitlDeliveries.id });
  if (saved.length === 0) return;

  const shown = status === "blocked" ? "blocked_ssrf" : status === "pending" ? "retrying" : status;
  if (shown !== checkpoint.webhookStatus) {
    await db
      .update(hitlCheckpoints)
      .set({ webhookStatus: shown, updatedAt: new Date() })
      .where(eq(hitlCheckpoints.id, checkpoint.id));
  }
}

/** Sends the messages that are due, or only one request's. Returns how many were tried. */
export async function sendDueMessages(
  options: { checkpointId?: string; send?: WebhookSender } = {}
): Promise<number> {
  const claimed = await claimDueDeliveries(options.checkpointId);
  const results = await Promise.allSettled(
    claimed.map((delivery) => deliver(delivery, options.send ?? sendSignedWebhook))
  );
  for (const [index, result] of results.entries()) {
    // Log the row, never the message, its address or its signature.
    if (result.status === "rejected") console.error("[hitl-messages] Delivery failed:", claimed[index]!.id);
  }
  return claimed.length;
}

/** Expires overdue requests in every workspace, so nobody has to open the queue for it. */
export async function expireOverdueEverywhere(): Promise<number> {
  const tenants = await db
    .selectDistinct({ orgId: hitlCheckpoints.orgId, sandboxId: hitlCheckpoints.sandboxId })
    .from(hitlCheckpoints)
    .where(
      and(
        eq(hitlCheckpoints.state, "PENDING_APPROVAL"),
        isNotNull(hitlCheckpoints.expiresAt),
        sql`${hitlCheckpoints.expiresAt} <= statement_timestamp()`
      )
    )
    .limit(50);
  let expired = 0;
  for (const tenant of tenants) {
    expired += await expireHitlCheckpoints(
      tenant.orgId ? { kind: "org", orgId: tenant.orgId } : { kind: "sandbox", sandboxId: tenant.sandboxId! }
    );
  }
  return expired;
}

let lastMaintenanceMs = 0;

/** Expiry and due messages, at most once per half minute in each server process. */
export async function runHitlMaintenance(): Promise<void> {
  if (Date.now() - lastMaintenanceMs < MAINTENANCE_INTERVAL_MS) return;
  lastMaintenanceMs = Date.now();
  try {
    await expireOverdueEverywhere();
    await sendDueMessages();
  } catch {
    console.error("[hitl-messages] Maintenance did not finish; the next run continues.");
  }
}

/** Uses ordinary traffic to keep messages moving between the scheduled runs. */
export function scheduleHitlMaintenance(): void {
  after(runHitlMaintenance);
}
