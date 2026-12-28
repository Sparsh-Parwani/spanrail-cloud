import { describe, expect, it } from "vitest";
import { getApprovalStatus, getMessageStatus, getSpendImpact } from "@/lib/approval-view";

const refund = { estimatedImpactCents: 142_000, proposedPayload: { amount_cents: 142_000 }, editedPayload: null };

describe("spend impact after an edit", () => {
  it("shows the first amount until something changes it", () => {
    expect(getSpendImpact(refund)).toEqual({ cents: 142_000, note: null });
  });
  it("follows the saved edit and the draft being typed", () => {
    expect(getSpendImpact({ ...refund, editedPayload: { amount_cents: 45_000 } })).toEqual({ cents: 45_000, note: "Edited, was $1,420.00" });
    expect(getSpendImpact(refund, { amount_cents: 9_900 })).toEqual({ cents: 9_900, note: "Edited, was $1,420.00" });
  });
  it("does not show the old amount when the edit removes it", () => {
    expect(getSpendImpact(refund, {})).toEqual({ cents: null, note: "Edited, was $1,420.00" });
  });
  it("marks an estimate it cannot recalculate as the first one", () => {
    expect(getSpendImpact({ ...refund, estimatedImpactCents: 200_000 }, { amount_cents: 1 })).toEqual({ cents: 200_000, note: "First estimate, before the edit" });
  });
  it("leaves an edit to another field alone", () => {
    expect(getSpendImpact(refund, { amount_cents: 142_000, note: "ok" })).toEqual({ cents: 142_000, note: null });
  });
});

describe("the message to the requester's server", () => {
  it("has words for every saved status and none before the decision", () => {
    for (const webhookStatus of ["pending", "retrying", "delivered", "failed", "blocked_ssrf", "missing_secret"]) {
      expect(getMessageStatus({ state: "EXPIRED", webhookStatus })).toMatch(/^Message to your server: /);
      expect(getMessageStatus({ state: "EXPIRED", webhookStatus })).not.toContain("_");
      expect(getMessageStatus({ state: "PENDING_APPROVAL", webhookStatus })).toBeNull();
    }
    expect(getMessageStatus({ state: "APPROVED", webhookStatus: null })).toBeNull();
  });
});

describe("approval state words", () => {
  it.each(["PENDING_APPROVAL", "APPROVED", "EDITED_APPROVED", "COMPLETED", "REJECTED", "EXPIRED", "SOMETHING_NEW"])(
    "never shows the raw value %s", (state) => {
      expect(getApprovalStatus({ state, workerStatus: null }).label).not.toContain(state);
      expect(getApprovalStatus({ state, workerStatus: null }).label).not.toMatch(/_|retrying/i);
    });

  it.each([
    ["APPROVED", null, "Approved · worker pending", "waiting"],
    ["APPROVED", "succeeded", "Approved · worker succeeded", "pass"],
    ["APPROVED", "failed", "Approved · worker failed", "fail"],
    ["EDITED_APPROVED", null, "Edited · worker pending", "waiting"],
    ["EDITED_APPROVED", "succeeded", "Edited · worker succeeded", "pass"],
    ["EDITED_APPROVED", "failed", "Edited · worker failed", "fail"],
  ] as const)("shows %s with the worker's result %s", (state, workerStatus, label, tone) => {
    expect(getApprovalStatus({ state, workerStatus })).toEqual({ label, tone });
  });
});
