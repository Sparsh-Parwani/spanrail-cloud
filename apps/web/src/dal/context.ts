import "server-only";
import { cache } from "react";
import { eq } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { ensureUserHasActiveOrganization } from "@/dal/org";
import { consumeRateLimitBucket, findActiveSandboxByCookie, SANDBOX_COOKIE_NAME } from "@/dal/sandbox";
import { db } from "@/db";
import { organization } from "@/db/schema";
import { auth } from "@/lib/auth";
import {
  canOrgRolePerform,
  canReadonlyPreviewPerform,
  canSandboxPerform,
  normalizeOrgRole,
  sanitizeCallbackUrl,
  type OrgRole,
  type WorkspaceCapability,
} from "@/lib/permissions";
import { RateLimitError } from "@/lib/rate-limit";

const API_KEY_CALLS_PER_MINUTE = 120;

const CRAWLER_UA_RE =
  /bot|crawler|spider|slurp|facebookexternalhit|twitterbot|slackbot|discordbot|whatsapp|linkedinbot|embedly|quora|pinterest|bingpreview|google-inspectiontool/i;

export type OrgWorkspaceContext = {
  kind: "org";
  tenantKey: string;
  orgId: string;
  orgName: string;
  orgSlug: string;
  userId: string;
  userEmail: string;
  userName: string;
  role: OrgRole;
};

export type SandboxWorkspaceContext = {
  kind: "sandbox";
  tenantKey: string;
  sandboxId: string;
  writeCount: number;
  liveLlmCalls: number;
  simFailureMode: boolean;
  expiresAt: Date;
};

export type ReadonlyPreviewContext = {
  kind: "readonly_preview";
  tenantKey: string;
};

export type WorkspaceContext =
  | OrgWorkspaceContext
  | SandboxWorkspaceContext
  | ReadonlyPreviewContext;

export class AuthorizationError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 403, code = "FORBIDDEN") {
    super(message);
    this.name = "AuthorizationError";
    this.status = status;
    this.code = code;
  }
}

export const resolveWorkspaceContext = cache(async (): Promise<WorkspaceContext | null> => {
  const reqHeaders = await headers();
  const authSession = await auth.api.getSession({ headers: reqHeaders });

  if (authSession?.user && authSession?.session) {
    const activeOrg = await ensureUserHasActiveOrganization({
      userId: authSession.user.id,
      userName: authSession.user.name,
      sessionId: authSession.session.id,
      currentActiveOrgId: (authSession.session as { activeOrganizationId?: string | null })
        .activeOrganizationId,
    });

    const role = normalizeOrgRole(activeOrg.role);
    return {
      kind: "org",
      tenantKey: `org:${activeOrg.orgId}`,
      orgId: activeOrg.orgId,
      orgName: activeOrg.orgName,
      orgSlug: activeOrg.orgSlug,
      userId: authSession.user.id,
      userEmail: authSession.user.email,
      userName: authSession.user.name,
      role,
    };
  }

  const cookieStore = await cookies();
  const sandboxCookie = cookieStore.get(SANDBOX_COOKIE_NAME)?.value;
  const sandbox = await findActiveSandboxByCookie(sandboxCookie);
  if (!sandbox) {
    return null;
  }

  return {
    kind: "sandbox",
    tenantKey: `sandbox:${sandbox.id}`,
    sandboxId: sandbox.id,
    writeCount: sandbox.writeCount,
    liveLlmCalls: sandbox.liveLlmCalls,
    simFailureMode: sandbox.simFailureMode,
    expiresAt: sandbox.expiresAt,
  };
});

/**
 * Use in Server Components for instant zero-auth sandbox entry or active org load.
 * Search crawlers and link unfurlers receive a zero-write readonly_preview context
 * so bots never mint sandbox rows in Postgres.
 */
export async function requireWorkspaceOrBootstrap(currentPath = "/"): Promise<WorkspaceContext> {
  const ctx = await resolveWorkspaceContext();
  if (ctx) return ctx;

  const reqHeaders = await headers();
  const ua = reqHeaders.get("user-agent") ?? "";
  if (CRAWLER_UA_RE.test(ua) && !ua.includes("HeadlessChrome")) {
    return {
      kind: "readonly_preview",
      tenantKey: "readonly_preview",
    };
  }

  const safeNext = sanitizeCallbackUrl(currentPath, "/");
  redirect(`/api/sandbox/bootstrap?next=${encodeURIComponent(safeNext)}`);
}

/**
 * Use in Server Actions & Route Handlers where redirecting is inappropriate.
 */
export async function requireWorkspaceContext(): Promise<
  OrgWorkspaceContext | SandboxWorkspaceContext
> {
  const ctx = await resolveWorkspaceContext();
  if (!ctx || ctx.kind === "readonly_preview") {
    throw new AuthorizationError(
      "Active workspace session or sandbox cookie required.",
      401,
      "UNAUTHENTICATED"
    );
  }
  return ctx;
}

export function assertCapability(
  ctx: WorkspaceContext,
  capability: WorkspaceCapability
): void {
  if (ctx.kind === "org") {
    if (!canOrgRolePerform(ctx.role, capability)) {
      throw new AuthorizationError(
        `Role '${ctx.role}' is not permitted to perform '${capability}'.`,
        403,
        "INSUFFICIENT_ROLE"
      );
    }
    return;
  }

  if (ctx.kind === "readonly_preview") {
    if (!canReadonlyPreviewPerform(capability)) {
      throw new AuthorizationError(
        "Read-only preview cannot execute mutations.",
        403,
        "READONLY_PREVIEW"
      );
    }
    return;
  }

  if (!canSandboxPerform(capability)) {
    throw new AuthorizationError(
      `Sign in to an organization with admin permissions to perform '${capability}'.`,
      403,
      "SANDBOX_RESTRICTED"
    );
  }
}

/**
 * Returns the workspace of a valid key and null for any other. A valid key over its limit throws
 * RateLimitError, so a busy worker is not told that its key is wrong.
 */
export async function verifyOrgApiKeyHeader(
  authorizationHeader: string | null
): Promise<{ orgId: string; keyId: string; keyName: string | null } | null> {
  if (!authorizationHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  const rawKey = match?.[1]?.trim();
  if (!rawKey) return null;

  const verification = await auth.api.verifyApiKey({
    body: {
      key: rawKey,
    },
  });

  if (!verification?.valid || !verification.key?.referenceId) {
    return null;
  }

  const rate = await consumeRateLimitBucket({
    key: `api_key:${verification.key.id}`,
    limit: API_KEY_CALLS_PER_MINUTE,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    throw new RateLimitError(
      `This API key is over its limit of ${API_KEY_CALLS_PER_MINUTE} calls a minute.`,
      rate.resetAt
    );
  }

  const orgId = String(verification.key.referenceId);
  const [orgRow] = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, orgId))
    .limit(1);

  if (!orgRow) {
    return null;
  }

  return {
    orgId: orgRow.id,
    keyId: verification.key.id,
    keyName: verification.key.name ?? null,
  };
}