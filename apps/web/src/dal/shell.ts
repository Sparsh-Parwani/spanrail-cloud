import "server-only";
import { eq } from "drizzle-orm";
import type { WorkspaceContext } from "@/dal/context";
import { listHitlCheckpoints, type HitlCheckpointDto } from "@/dal/hitl";
import { getTenantPolicy } from "@/dal/traces";
import { db } from "@/db";
import { orgBillingMeters } from "@/db/schema";
import type { GuardrailPolicyConfig } from "@/lib/guardrails";
import { PLAN_LIMITS } from "@/lib/polar";

export interface WorkspaceShellData {
  workspace:
    | {
        kind: "org";
        orgId: string;
        orgName: string;
        orgSlug: string;
        userName: string;
        userEmail: string;
        role: "owner" | "admin" | "approver" | "viewer";
      }
    | {
        kind: "sandbox";
        sandboxId: string;
        writeCount: number;
        liveLlmCalls: number;
        expiresAt: string;
      };
  policy: GuardrailPolicyConfig;
  quota: {
    planSlug: string;
    used: number;
    limit: number;
    label: string;
  };
  initialCheckpoints: HitlCheckpointDto[];
}

export async function loadWorkspaceShellData(
  ctx: WorkspaceContext
): Promise<WorkspaceShellData> {
  const [policy, initialCheckpoints, meterRow] = await Promise.all([
    getTenantPolicy(ctx),
    listHitlCheckpoints(ctx, { state: "all", limit: 50 }),
    ctx.kind === "org"
      ? db
          .select()
          .from(orgBillingMeters)
          .where(eq(orgBillingMeters.orgId, ctx.orgId))
          .limit(1)
      : Promise.resolve([]),
  ]);

  if (ctx.kind === "org") {
    const meter = meterRow[0];
    return {
      workspace: {
        kind: "org",
        orgId: ctx.orgId,
        orgName: ctx.orgName,
        orgSlug: ctx.orgSlug,
        userName: ctx.userName,
        userEmail: ctx.userEmail,
        role: ctx.role,
      },
      policy,
      quota: {
        planSlug: meter?.planSlug ?? "free",
        used: meter?.tracesUsedPeriod ?? 0,
        limit: meter?.monthlyTraceLimit ?? PLAN_LIMITS.free,
        label: "Monthly traces",
      },
      initialCheckpoints,
    };
  }

  return {
    workspace: {
      kind: "sandbox",
      sandboxId: ctx.sandboxId,
      writeCount: ctx.writeCount,
      liveLlmCalls: ctx.liveLlmCalls,
      expiresAt: ctx.expiresAt.toISOString(),
    },
    policy,
    quota: {
      planSlug: "sandbox",
      used: ctx.writeCount,
      limit: 250,
      label: "Sandbox writes",
    },
    initialCheckpoints,
  };
}