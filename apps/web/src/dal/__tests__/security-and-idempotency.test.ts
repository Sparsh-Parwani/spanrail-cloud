import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock server-only so Vitest (Node runtime) can import server DAL modules cleanly
vi.mock("server-only", () => ({}));

// Mock next/cache & next/headers for isolated unit testing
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

const dbMocks = vi.hoisted(() => {
  const seenWebhooks = new Set<string>();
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
      })),
    })),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => []),
        })),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(async () => []),
      })),
    })),
  };

  return {
    seenWebhooks,
    mockTx,
    db: {
      transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
      select: vi.fn(),
      update: vi.fn(),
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
import { ConflictError, decideHitlCheckpoint } from "@/dal/hitl";
import { getTraceWithSpans } from "@/dal/traces";
import { processPolarWebhookIdempotently } from "@/lib/polar";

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

describe("DAL security, IDOR denial, HITL 409 lock & webhook idempotency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.seenWebhooks.clear();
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

  it("throws 409 ConflictError on stale HITL checkpoint optimistic lock version", async () => {
    // 1. Policy lookup -> simFailureMode false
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
    // 2. Policy lookup inside decideHitlCheckpoint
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
    // 3. Optimistic lock UPDATE returns 0 rows (already decided)
    dbMocks.db.update.mockReturnValueOnce({
      set: () => ({
        where: () => ({
          returning: async () => [],
        }),
      }),
    });
    // 4. Lookup existing checkpoint finds it is already COMPLETED v2
    dbMocks.db.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              id: "33333333-3333-4333-8333-333333333333",
              state: "COMPLETED",
              version: 2,
            },
          ],
        }),
      }),
    });

    await expect(
      decideHitlCheckpoint(approverCtx, {
        checkpointId: "33333333-3333-4333-8333-333333333333",
        expectedVersion: 1,
        decision: "approve",
      })
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("deduplicates duplicate Polar webhook deliveries with zero second quota mutation", async () => {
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
});