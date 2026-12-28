import type { HitlCheckpointDto } from "@/dal/hitl";
import { formatCents } from "@/lib/format";

export type ApprovalTone = "waiting" | "pass" | "fail" | "neutral";

export interface ApprovalStatusView {
  label: string;
  tone: ApprovalTone;
}

function getWorkerView(decision: string, workerStatus: HitlCheckpointDto["workerStatus"]): ApprovalStatusView {
  if (workerStatus === "succeeded") return { label: `${decision} · worker succeeded`, tone: "pass" };
  if (workerStatus === "failed") return { label: `${decision} · worker failed`, tone: "fail" };
  return { label: `${decision} · worker pending`, tone: "waiting" };
}

/** Words for every state the server saves. The tone picks the color and the sign. */
export function getApprovalStatus(
  checkpoint: Pick<HitlCheckpointDto, "state" | "workerStatus">
): ApprovalStatusView {
  switch (checkpoint.state) {
    case "PENDING_APPROVAL":
      return { label: "Pending approval", tone: "waiting" };
    case "APPROVED":
      return getWorkerView("Approved", checkpoint.workerStatus);
    case "EDITED_APPROVED":
      return getWorkerView("Edited", checkpoint.workerStatus);
    case "COMPLETED":
      return { label: "Demo completed", tone: "pass" };
    case "REJECTED":
      return { label: "Rejected", tone: "fail" };
    case "EXPIRED":
      return { label: "Expired", tone: "neutral" };
    default:
      return { label: "Unknown state", tone: "neutral" };
  }
}

export interface SpendImpact {
  cents: number | null;
  /** One short line under the amount, or null when nothing changed. */
  note: string | null;
}

function readAmountCents(payload: Record<string, unknown>): number | null {
  const value = payload.amount_cents ?? payload.amountCents;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

/**
 * The amount an approval would spend. An edited amount replaces the first estimate only when
 * that estimate was the payload's own amount; otherwise the estimate stays and says it is old.
 */
export function getSpendImpact(
  checkpoint: Pick<HitlCheckpointDto, "estimatedImpactCents" | "proposedPayload" | "editedPayload">,
  draft?: Record<string, unknown> | null
): SpendImpact {
  const first = checkpoint.estimatedImpactCents;
  const edited = draft ?? checkpoint.editedPayload;
  const before = readAmountCents(checkpoint.proposedPayload);
  const after = edited ? readAmountCents(edited) : before;
  if (after === before) return { cents: first, note: null };
  if (first !== null && first !== before) return { cents: first, note: "First estimate, before the edit" };
  return { cents: after, note: before === null ? null : `Edited, was ${formatCents(before)}` };
}
