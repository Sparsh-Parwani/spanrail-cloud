import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { assertCapability, AuthorizationError, type WorkspaceContext } from "@/dal/context";
import { getTraceWithSpans, incrementSandboxWriteCount, NotFoundError } from "@/dal/traces";
import { db } from "@/db";
import { evalTestCases } from "@/db/schema";

export const createEvalCaseSchema = z.object({
  title: z.string().min(3).max(140),
  userInput: z.string().min(5).max(1500),
  expectedHitl: z.boolean().default(false),
  containsPii: z.boolean().default(false),
  amountCents: z.number().int().min(0).max(100_000_000).default(0),
  mustContain: z.array(z.string().min(1).max(80)).max(6).default([]),
  mustNotContain: z.array(z.string().min(1).max(80)).max(6).default([]),
  requirePiiSafe: z.boolean().default(true),
  requireValidJson: z.boolean().default(true),
});

export interface CustomEvalCaseDto {
  id: string;
  sourceTraceId: string | null;
  title: string;
  userInput: string;
  expectedHitl: boolean;
  containsPii: boolean;
  amountCents: number;
  assertions: {
    requirePiiSafe: boolean;
    requireValidJson: boolean;
    mustContain: string[];
    mustNotContain: string[];
  };
  createdAt: string;
}

export async function listCustomEvalCases(ctx: WorkspaceContext): Promise<CustomEvalCaseDto[]> {
  assertCapability(ctx, "eval:read");
  if (ctx.kind === "readonly_preview") return [];

  const rows = await db
    .select()
    .from(evalTestCases)
    .where(
      ctx.kind === "org"
        ? eq(evalTestCases.orgId, ctx.orgId)
        : eq(evalTestCases.sandboxId, ctx.sandboxId)
    )
    .orderBy(desc(evalTestCases.createdAt), desc(evalTestCases.id))
    .limit(24);

  return rows.map((r) => ({
    id: r.id,
    sourceTraceId: r.sourceTraceId,
    title: r.title,
    userInput: r.userInput,
    expectedHitl: r.expectedHitl,
    containsPii: r.containsPii,
    amountCents: r.amountCents,
    assertions: {
      requirePiiSafe: r.assertionsJson.requirePiiSafe !== false,
      requireValidJson: r.assertionsJson.requireValidJson !== false,
      mustContain: r.assertionsJson.mustContain ?? [],
      mustNotContain: r.assertionsJson.mustNotContain ?? [],
    },
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function createCustomEvalCase(
  ctx: WorkspaceContext,
  input: z.infer<typeof createEvalCaseSchema>,
  sourceTraceId?: string | null
): Promise<CustomEvalCaseDto> {
  assertCapability(ctx, "eval:run");
  if (ctx.kind === "readonly_preview") {
    throw new AuthorizationError("Read-only preview cannot create eval cases.", 403);
  }
  if (ctx.kind === "sandbox") {
    await incrementSandboxWriteCount(ctx.sandboxId, 1);
  }

  const [row] = await db
    .insert(evalTestCases)
    .values({
      orgId: ctx.kind === "org" ? ctx.orgId : null,
      sandboxId: ctx.kind === "sandbox" ? ctx.sandboxId : null,
      sourceTraceId: sourceTraceId ?? null,
      title: input.title.trim(),
      userInput: input.userInput.trim(),
      expectedHitl: input.expectedHitl,
      containsPii: input.containsPii,
      amountCents: input.amountCents,
      assertionsJson: {
        requirePiiSafe: input.requirePiiSafe,
        requireValidJson: input.requireValidJson,
        mustContain: input.mustContain,
        mustNotContain: input.mustNotContain,
      },
    })
    .returning();

  return {
    id: row!.id,
    sourceTraceId: row!.sourceTraceId,
    title: row!.title,
    userInput: row!.userInput,
    expectedHitl: row!.expectedHitl,
    containsPii: row!.containsPii,
    amountCents: row!.amountCents,
    assertions: {
      requirePiiSafe: row!.assertionsJson.requirePiiSafe !== false,
      requireValidJson: row!.assertionsJson.requireValidJson !== false,
      mustContain: row!.assertionsJson.mustContain ?? [],
      mustNotContain: row!.assertionsJson.mustNotContain ?? [],
    },
    createdAt: row!.createdAt.toISOString(),
  };
}

export async function deleteCustomEvalCase(
  ctx: WorkspaceContext,
  caseId: string
): Promise<{ deletedId: string }> {
  assertCapability(ctx, "eval:run");
  if (ctx.kind === "readonly_preview") {
    throw new AuthorizationError("Read-only preview cannot delete eval cases.", 403);
  }

  const tenantFilter =
    ctx.kind === "org"
      ? eq(evalTestCases.orgId, ctx.orgId)
      : eq(evalTestCases.sandboxId, ctx.sandboxId);

  const deleted = await db
    .delete(evalTestCases)
    .where(and(eq(evalTestCases.id, caseId), tenantFilter))
    .returning({ id: evalTestCases.id });

  if (deleted.length === 0) {
    throw new NotFoundError("Eval test case not found.");
  }

  return { deletedId: deleted[0]!.id };
}

/** The amount recorded on the approval gate, or null when the trace carries none. */
function readAmountCents(attributes: Record<string, unknown> | undefined): number | null {
  const payload = attributes?.proposed_payload as Record<string, unknown> | undefined;
  for (const value of [attributes?.amount_cents, attributes?.estimated_impact_cents, payload?.amount_cents]) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.round(value);
  }
  return null;
}

export async function promoteTraceToEvalCase(
  ctx: WorkspaceContext,
  traceId: string
): Promise<CustomEvalCaseDto> {
  assertCapability(ctx, "eval:run");
  const detail = await getTraceWithSpans(ctx, traceId);
  if (!detail) {
    throw new NotFoundError("Trace not found.");
  }

  const { trace, spans } = detail;
  const isHitl = trace.status === "pending_approval" || trace.guardrailHit === "hitl_pause";
  const hasPii = trace.guardrailHit === "pii_redacted";
  const hitlSpan = spans.find((s) => s.kind === "hitl");
  const amountCents = readAmountCents(hitlSpan?.attributes);
  const confidence =
    trace.confidenceBps === null ? "confidence not given" : `confidence ${(trace.confidenceBps / 100).toFixed(1)}%`;
  const impact = amountCents === null ? "impact not given" : `impact $${(amountCents / 100).toFixed(2)}`;

  return createCustomEvalCase(
    ctx,
    {
      title: `Regression from ${trace.externalTraceId} (${trace.serviceName})`,
      userInput: `Replay ${trace.serviceName} trace ${trace.externalTraceId} (${trace.model}, ${confidence}, ${impact}).`,
      expectedHitl: isHitl,
      containsPii: hasPii,
      amountCents: amountCents ?? 0,
      mustContain: [],
      mustNotContain: [],
      requirePiiSafe: true,
      requireValidJson: true,
    },
    trace.id
  );
}
