import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
vi.mock("@/dal/context", () => ({
  AuthorizationError: class extends Error {},
  verifyOrgApiKeyHeader: vi.fn(async () => ({ orgId: "test-ci", keyId: "test-key", keyName: "Test" })),
}));
vi.mock("@/dal/sandbox", () => ({ consumeRateLimitBucket: vi.fn(async () => ({ allowed: true })) }));
vi.mock("@/dal/evals", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/dal/evals")>();
  return { ...actual, executePromptDiffEval: vi.fn() };
});
import { executePromptDiffEval, type EvalRunDto } from "@/dal/evals";
import { POST } from "./route";

const request = () => new NextRequest("http://localhost/api/v1/evals/run", {
  method: "POST", headers: { authorization: "Bearer isolated-test" },
  body: JSON.stringify({ baselinePrompt: "Process refund requests", candidatePrompt: "Return json and requires_hitl", mode: "auto" }),
});
const run = (patch: Partial<EvalRunDto> = {}) => ({
  status: "completed", mode: "live_gemini", casesTotal: 1, casesPassedCandidate: 1,
  results: [{ provenance: "provider" }], ...patch,
}) as EvalRunDto;

describe("real CI route fails closed", () => {
  beforeEach(() => vi.clearAllMocks());
  it("requires provider execution and returns a failed gate on provider failure", async () => {
    vi.mocked(executePromptDiffEval).mockImplementationOnce(async (_ctx, _input, emit) => {
      emit({ type: "error", code: "PROVIDER_RUN_FAILED", error: "Provider offline" }); return null;
    });
    const response = await POST(request());
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, passed: false });
    expect(executePromptDiffEval).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.any(Function), expect.anything(), { requireProvider: true });
  });
  it.each([
    null,
    run({ mode: "deterministic_replay" }),
    run({ results: [] }),
    run({ status: "running" }),
    run({ results: [{ provenance: "simulation" }] as EvalRunDto["results"] }),
  ])("does not pass an absent, simulated, incomplete or unproven run %#", async (result) => {
    vi.mocked(executePromptDiffEval).mockResolvedValueOnce(result);
    const response = await POST(request());
    expect(response.status).not.toBe(200);
    expect(await response.json()).toMatchObject({ passed: false });
  });
  it("passes only a completed provider run with the complete result set", async () => {
    vi.mocked(executePromptDiffEval).mockResolvedValueOnce(run());
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ passed: true });
  });
});
