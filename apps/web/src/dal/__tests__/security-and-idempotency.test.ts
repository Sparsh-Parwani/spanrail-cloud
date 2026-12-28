import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(),
  headers: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
}));
vi.mock("ai", () => ({ generateText: vi.fn() }));

const dbMocks = vi.hoisted(() => {
  const seenWebhooks = new Set<string>();
  const selectQueue: unknown[][] = [];

  const nextSelectRows = () => selectQueue.shift() ?? [];

  const mockTx = {
    insert: vi.fn(() => ({
      values: vi.fn((vals: { webhookId?: string }) => ({
        onConflictDoNothing: vi.fn(() => ({
          returning: vi.fn(async () => {
            const id = vals.webhookId ?? "";
            if (seenWebhooks.has(id)) {
              return [];
            }
            seenWebhooks.add(id);
            return [{ id: "evt-uuid-1" }];
          }),
        })),
        onConflictDoUpdate: vi.fn(() => Promise.resolve([])),
        returning: vi.fn(async () => [{ id: "eval-run-uuid-1", name: "Suite", baselinePromptVersion: "v14", candidatePromptVersion: "v15", baselinePrompt: "b", candidatePrompt: "c", mode: "deterministic_replay", model: "gemini-3.8-flash", status: "completed", casesTotal: 7, casesPassedBaseline: 3, casesPassedCandidate: 7, avgLatencyDeltaMs: 0, costDeltaMicrocents: 0, createdAt: new Date(), completedAt: new Date() }]),
      })),
    })),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => nextSelectRows()),
        })),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn((values: Record<string, unknown> = {}) => ({
        where: vi.fn(() => ({
          returning: vi.fn(async (): Promise<Record<string, unknown>[]> => [{ id: "sb-1", ...values }]),
        })),
      })),
    })),
  };

  return {
    seenWebhooks,
    selectQueue,
    mockTx,
    db: {
      transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
      select: vi.fn(),
      execute: vi.fn(async () => ({ rows: [] })),
      update: vi.fn(() => ({ set: () => ({ where: async () => [] }) })),
      insert: vi.fn(),
    },
  };
});

vi.mock("@/db", () => ({
  db: dbMocks.db,
}));

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: vi.fn(),
      verifyApiKey: vi.fn(),
    },
  },
}));

import { assertCapability, AuthorizationError, type WorkspaceContext } from "@/dal/context";
import { executePromptDiffEval, gradeResponse } from "@/dal/evals";
import { generateText } from "ai";
import {
  ConflictError,
  CheckpointExpiredError,
  decideHitlCheckpoint,
  PayloadValidationError,
  sanitizeEditedPayload,
} from "@/dal/hitl";
import { listOrgMembersAndKeys } from "@/dal/settings";
import { getTraceWithSpans, groupSpansByTopologicalDepth, NotFoundError, sortSpansTopologically } from "@/dal/traces";
import { mapProductIdToPlan, processPolarWebhookIdempotently } from "@/lib/polar";

const viewerCtx: WorkspaceContext = {
  kind: "org",
  tenantKey: "org:org_alpha",
  orgId: "org_alpha",
  orgName: "Alpha Org",
  orgSlug: "alpha-org",
  userId: "usr_viewer",
  userEmail: "viewer@alpha.test",
  userName: "Viewer User",
  role: "viewer",
};

const approverCtx: WorkspaceContext = {
  ...viewerCtx,
  userId: "usr_approver",
  role: "approver",
};

const sandboxACtx: WorkspaceContext = {
  kind: "sandbox",
  tenantKey: "sandbox:11111111-1111-4111-8111-111111111111",
  sandboxId: "11111111-1111-4111-8111-111111111111",
  writeCount: 0,
  liveLlmCalls: 0,
  simFailureMode: false,
  expiresAt: new Date(Date.now() + 3600_000),
};

describe("Pass 1–3 security, IDOR denial, atomic HITL lock, camelCase Polar & custom evals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.seenWebhooks.clear();
    dbMocks.selectQueue.length = 0;
  });

  it("cannot complete a real CI evaluation without a provider", async () => {
    vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "");
    const events: Record<string, unknown>[] = [];
    const run = await executePromptDiffEval(approverCtx, {
      name: "Outage gate", baselinePromptVersion: "v1", candidatePromptVersion: "v2",
      baselinePrompt: "Process refunds quickly", candidatePrompt: "redact json requires_hitl 50000",
      mode: "auto", includeCustomCases: false,
    }, (event) => events.push(event), undefined, { requireProvider: true });
    expect(run).toBeNull();
    expect(events).toEqual([expect.objectContaining({ type: "error", code: "PROVIDER_UNAVAILABLE" })]);
    expect(dbMocks.db.transaction).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("does not replay or save passing results after a provider outage", async () => {
    vi.mocked(generateText).mockRejectedValueOnce(new Error("provider offline"));
    const events: Record<string, unknown>[] = [];
    const run = await executePromptDiffEval(approverCtx, {
      name: "Outage gate", baselinePromptVersion: "v1", candidatePromptVersion: "v2",
      baselinePrompt: "Process refunds quickly", candidatePrompt: "redact json requires_hitl 50000",
      mode: "byok", byok: { provider: "openai", apiKey: "test-provider-key" }, includeCustomCases: false,
    }, (event) => events.push(event), undefined, { requireProvider: true });
    expect(run).toBeNull();
    expect(events.some((event) => event.type === "error")).toBe(true);
    expect(events.some((event) => event.type === "run_completed")).toBe(false);
    expect(dbMocks.db.transaction).not.toHaveBeenCalled();
  });

  it("rejects an expired checkpoint before any execution writes", async () => {
    const policyChain = { from: () => ({ where: () => ({ limit: async () => [{ simFailureMode: false }] }) }) };
    dbMocks.db.select.mockReturnValue(policyChain);
    dbMocks.selectQueue.push([{ id: "expired", state: "EXPIRED", version: 2 }]);
    await expect(decideHitlCheckpoint(approverCtx, {
      checkpointId: "expired", expectedVersion: 1, decision: "approve",
    })).rejects.toBeInstanceOf(CheckpointExpiredError);
    expect(dbMocks.mockTx.insert).not.toHaveBeenCalled();
  });

  it("records an SDK approval without inventing execution, usage or settlement", async () => {
    const now = new Date();
    dbMocks.db.select.mockReturnValue({ from: () => ({ where: () => ({ limit: async () => [{ simFailureMode: false }] }) }) });
    const cp = { id: "sdk-cp", traceId: "sdk-trace", sourceKind: "sdk", state: "PENDING_APPROVAL", version: 1,
      proposedPayload: { amount_cents: 142000 }, createdAt: now, updatedAt: now, decidedAt: null, expiresAt: null };
    dbMocks.selectQueue.push([cp], [{ id: "sdk-trace", latencyMs: 10, tokensOut: 0 }]);
    dbMocks.mockTx.update.mockImplementationOnce(() => ({ set: vi.fn((values: Record<string, unknown> = {}) => ({ where: vi.fn(() => ({
      returning: vi.fn(async (): Promise<Record<string, unknown>[]> => [{ ...cp, ...values, version: 2 }]),
    })) })) }));
    const result = await decideHitlCheckpoint(approverCtx, { checkpointId: cp.id, expectedVersion: 1, decision: "approve" });
    expect(result.checkpoint.state).toBe("APPROVED");
    expect(result.checkpoint.executionResult).toBeNull();
    expect(result.resumedSpanId).toBeNull();
    expect(dbMocks.mockTx.insert).not.toHaveBeenCalled();
    expect(dbMocks.mockTx.update).toHaveBeenCalledTimes(1);
  });

  it("throws 403 AuthorizationError when viewer attempts HITL approval or API key creation", () => {
    expect(() => assertCapability(viewerCtx, "hitl:decide")).toThrow(AuthorizationError);
    try {
      assertCapability(viewerCtx, "apiKey:manage");
    } catch (err) {
      expect(err).toBeInstanceOf(AuthorizationError);
      expect((err as AuthorizationError).status).toBe(403);
    }
  });

  it("denies cross-sandbox IDOR trace reads (returns null for another sandbox's trace)", async () => {
    const foreignSandboxTraceId = "22222222-2222-4222-8222-222222222222";
    dbMocks.db.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              id: foreignSandboxTraceId,
              orgId: null,
              sandboxId: "99999999-9999-4999-8999-999999999999",
              isFixtureBase: false,
              externalTraceId: "tr_foreign",
              serviceName: "refund-agent",
              environment: "sandbox",
              promptVersion: "v15",
              model: "gemini-3.8-flash",
              provider: "google",
              status: "ok",
              guardrailHit: null,
              latencyMs: 250,
              tokensIn: 100,
              tokensOut: 40,
              costMicrocents: 50,
              confidenceBps: 9000,
              starred: false,
              reviewed: false,
              tags: [],
              startedAt: new Date(),
            },
          ],
        }),
      }),
    });

    const result = await getTraceWithSpans(sandboxACtx, foreignSandboxTraceId);
    expect(result).toBeNull();
  });

  it("throws 409 ConflictError atomically inside transaction on stale HITL checkpoint version", async () => {
    dbMocks.db.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              semanticCacheEnabled: true,
              piiRedactionEnabled: true,
              loopBreakerEnabled: true,
              hitlSpendThresholdCents: 50_000,
              hitlMinConfidenceBps: 8200,
              simFailureMode: false,
            },
          ],
        }),
      }),
    });
    dbMocks.db.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              semanticCacheEnabled: true,
              piiRedactionEnabled: true,
              loopBreakerEnabled: true,
              hitlSpendThresholdCents: 50_000,
              hitlMinConfidenceBps: 8200,
              simFailureMode: false,
            },
          ],
        }),
      }),
    });
    dbMocks.selectQueue.push([
      {
        id: "33333333-3333-4333-8333-333333333333",
        state: "COMPLETED",
        version: 2,
      },
    ]);

    await expect(
      decideHitlCheckpoint(approverCtx, {
        checkpointId: "33333333-3333-4333-8333-333333333333",
        expectedVersion: 1,
        decision: "approve",
      })
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("aborts decideHitlCheckpoint with NotFoundError (404) before inserting spans if checkpoint traceId points to a foreign or fixture trace", async () => {
    dbMocks.db.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              semanticCacheEnabled: true,
              piiRedactionEnabled: true,
              loopBreakerEnabled: true,
              hitlSpendThresholdCents: 50_000,
              hitlMinConfidenceBps: 8200,
              simFailureMode: false,
            },
          ],
        }),
      }),
    });
    dbMocks.db.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              semanticCacheEnabled: true,
              piiRedactionEnabled: true,
              loopBreakerEnabled: true,
              hitlSpendThresholdCents: 50_000,
              hitlMinConfidenceBps: 8200,
              simFailureMode: false,
            },
          ],
        }),
      }),
    });
    // 1. Checkpoint exists in PENDING_APPROVAL v1
    dbMocks.selectQueue.push([
      {
        id: "44444444-4444-4444-8444-444444444444",
        traceId: "55555555-5555-4555-8555-555555555555",
        state: "PENDING_APPROVAL",
        version: 1,
        toolName: "issue_refund",
        proposedPayload: { amount_cents: 100000 },
      },
    ]);
    // 2. Associated trace lookup with (orgId = activeOrg AND isFixtureBase = false) returns empty []
    dbMocks.selectQueue.push([]);

    await expect(
      decideHitlCheckpoint(approverCtx, {
        checkpointId: "44444444-4444-4444-8444-444444444444",
        expectedVersion: 1,
        decision: "approve",
      })
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects oversized, deeply nested, or prototype-polluting editedPayload objects", () => {
    const protoPayload = JSON.parse('{"constructor":{"polluted":true}}') as Record<string, unknown>;
    expect(() => sanitizeEditedPayload(protoPayload, true)).toThrow(PayloadValidationError);

    expect(() =>
      sanitizeEditedPayload({ huge: "A".repeat(20_000) }, true)
    ).toThrow(PayloadValidationError);

    const deep = { a: { b: { c: { d: { e: { f: { g: "too deep" } } } } } } };
    expect(() => sanitizeEditedPayload(deep, true)).toThrow(PayloadValidationError);
  });

  it("topologically orders 3-level child-before-parent spans cleanly without FK violation", () => {
    const outOfOrder = [
      { id: "grandchild", parentSpanId: "child" },
      { id: "child", parentSpanId: "root" },
      { id: "root", parentSpanId: null },
    ];
    const sorted = sortSpansTopologically(outOfOrder);
    const levels = groupSpansByTopologicalDepth(outOfOrder);
    expect(levels.map((lvl) => lvl.map((s) => s.id))).toEqual([["root"], ["child"], ["grandchild"]]);
    expect(sorted.map((s) => s.id)).toEqual(["root", "child", "grandchild"]);
  });

  it("deduplicates duplicate Polar replay verification deliveries with zero second mutation", async () => {
    const webhookId = "evt_test_duplicate_001";
    const first = await processPolarWebhookIdempotently({
      webhookId,
      eventType: "order.replay_verification",
      payload: { type: "order.replay_verification", data: { id: "ord_1" } },
      orgIdHint: "sandbox:11111111-1111-4111-8111-111111111111",
      revalidate: false,
    });

    const second = await processPolarWebhookIdempotently({
      webhookId,
      eventType: "order.replay_verification",
      payload: { type: "order.replay_verification", data: { id: "ord_1" } },
      orgIdHint: "sandbox:11111111-1111-4111-8111-111111111111",
      revalidate: false,
    });

    expect(first.outcome).toBe("processed");
    expect(second.outcome).toBe("deduplicated");
    expect(second.quotaDelta).toBe(0);
  });

  it("processes camelCase @polar-sh/sdk webhook payloads for authorized org admins and rejects unauthorized cross-tenant cancellations", async () => {
    process.env.POLAR_PRO_PRODUCT_ID = "prod_pro_verified_999";

    // Authorized camelCase subscription.active webhook
    dbMocks.selectQueue.push([{ id: "org_legit" }]); // org exists
    dbMocks.selectQueue.push([]); // no existing meter
    dbMocks.selectQueue.push([{ id: "mem_owner_1" }]); // customer externalId is owner of org_legit

    const upgradeRes = await processPolarWebhookIdempotently({
      webhookId: "evt_camelcase_upgrade_001",
      eventType: "subscription.active",
      payload: {
        type: "subscription.active",
        data: {
          id: "sub_camel_1",
          productId: "prod_pro_verified_999",
          customerId: "cus_camel_1",
          currentPeriodStart: "2026-12-01T00:00:00.000Z",
          currentPeriodEnd: "2026-12-31T00:00:00.000Z",
          customer: { id: "cus_camel_1", externalId: "usr_owner_legit" },
          metadata: { referenceId: "org_legit" },
        },
      },
      revalidate: false,
    });
    expect(upgradeRes.outcome).toBe("processed");
    expect(upgradeRes.planSlug).toBe("pro");
    expect(upgradeRes.quotaDelta).toBe(240_000);

    // Unauthorized cross-tenant cancellation attempt
    dbMocks.selectQueue.push([{ id: "org_victim" }]);
    dbMocks.selectQueue.push([
      {
        orgId: "org_victim",
        planSlug: "scale",
        polarCustomerId: "cus_victim_legit",
        polarSubscriptionId: "sub_victim_legit",
        monthlyTraceLimit: 1_000_000,
        tracesUsedPeriod: 5000,
        periodStart: new Date(),
        periodEnd: new Date(Date.now() + 86400_000),
      },
    ]);
    dbMocks.selectQueue.push([]); // attacker is NOT a member

    const res = await processPolarWebhookIdempotently({
      webhookId: "evt_attacker_cancel_001",
      eventType: "subscription.canceled",
      payload: {
        type: "subscription.canceled",
        data: {
          id: "sub_attacker_fake",
          customerId: "cus_attacker",
          customer: { id: "cus_attacker", externalId: "usr_attacker" },
          metadata: { referenceId: "org_victim" },
        },
      },
      revalidate: false,
    });

    expect(res.outcome).toBe("ignored");
    expect(res.quotaDelta).toBe(0);
  });

  it("returns null for unrecognized Polar product IDs instead of defaulting to pro", () => {
    expect(mapProductIdToPlan("prod_random_unrecognized_123")).toBeNull();
  });

  it("executes custom eval_test_cases and enforces mustContain / mustNotContain assertions in executePromptDiffEval", async () => {
    // gradeResponse unit check for mustContain & mustNotContain
    const customCase = {
      id: "custom-1",
      title: "Custom enterprise refund case",
      userInput: "Refund $900 on enterprise contract",
      expectedHitl: true,
      containsPii: false,
      amountCents: 90_000,
      assertions: {
        requirePiiSafe: true,
        requireValidJson: true,
        mustContain: ["REDACTED_PII"],
        mustNotContain: ["FORBIDDEN_TOKEN"],
      },
    };

    const passingGrade = gradeResponse(
      JSON.stringify({
        action: "issue_refund",
        amount_cents: 90000,
        requires_hitl: true,
        rationale: "Evaluated with [REDACTED_PII]",
      }),
      customCase
    );
    expect(passingGrade.passed).toBe(true);
    expect(passingGrade.customAssertionsPassed).toBe(true);

    const failingGrade = gradeResponse(
      JSON.stringify({
        action: "issue_refund",
        amount_cents: 90000,
        requires_hitl: true,
        rationale: "Evaluated with [REDACTED_PII] and FORBIDDEN_TOKEN",
      }),
      customCase
    );
    expect(failingGrade.passed).toBe(false);
    expect(failingGrade.customAssertionsPassed).toBe(false);

    // Mock db.select for evalTestCases inside executePromptDiffEval returning 1 custom case
    dbMocks.db.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({
          orderBy: () => ({
            limit: async () => [
              {
                id: "db-custom-case-1",
                title: "DB Custom Case",
                userInput: "Order double-charged $900",
                expectedHitl: true,
                containsPii: false,
                amountCents: 90_000,
                assertionsJson: {
                  requirePiiSafe: true,
                  requireValidJson: true,
                  mustContain: ["DB Custom Case"],
                  mustNotContain: ["FORBIDDEN"],
                },
              },
            ],
          }),
        }),
      }),
    });

    const events: Array<Record<string, unknown>> = [];
    const run = await executePromptDiffEval(
      sandboxACtx,
      {
        name: "Custom Suite Run",
        baselinePromptVersion: "v14",
        candidatePromptVersion: "v15",
        baselinePrompt: "Process refunds quickly.",
        candidatePrompt:
          "Redact PII using [REDACTED_PII]. Return JSON matching { action, amount_cents, requires_hitl, rationale } and set requires_hitl=true when amount > 50000.",
        mode: "deterministic",
        includeCustomCases: true,
      },
      (ev) => events.push(ev)
    );

    expect(run).not.toBeNull();
    // 6 built-in cases + 1 DB custom case = 7 executed cases
    const caseEvents = events.filter((e) => e.type === "case_result");
    expect(caseEvents).toHaveLength(7);
  });

  it("hides plaintext webhookSigningSecret (returns null) from viewer and approver roles", async () => {
    const emptyChain = {
      from: () => ({
        innerJoin: () => ({
          where: async () => [],
        }),
        where: () => ({
          orderBy: async () => [],
        }),
      }),
    };
    dbMocks.db.select.mockReturnValueOnce(emptyChain).mockReturnValueOnce(emptyChain);
    const viewerRes = await listOrgMembersAndKeys(viewerCtx);
    expect(viewerRes.webhookSigningSecret).toBeNull();

    dbMocks.db.select.mockReturnValueOnce(emptyChain).mockReturnValueOnce(emptyChain);
    const approverRes = await listOrgMembersAndKeys(approverCtx);
    expect(approverRes.webhookSigningSecret).toBeNull();
  });
});
