import { createAccessControl } from "better-auth/plugins/access";
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from "better-auth/plugins/organization/access";

export const statement = {
  ...defaultStatements,
  trace: ["read", "annotate", "ingest"],
  hitl: ["read", "decide", "trigger"],
  eval: ["read", "run"],
  policy: ["read", "update"],
  billing: ["read", "manage"],
  apiKey: ["read", "create", "update", "delete"],
} as const;

export const ac = createAccessControl(statement);

export const owner = ac.newRole({
  ...ownerAc.statements,
  trace: ["read", "annotate", "ingest"],
  hitl: ["read", "decide", "trigger"],
  eval: ["read", "run"],
  policy: ["read", "update"],
  billing: ["read", "manage"],
  apiKey: ["read", "create", "update", "delete"],
});

export const admin = ac.newRole({
  ...adminAc.statements,
  trace: ["read", "annotate", "ingest"],
  hitl: ["read", "decide", "trigger"],
  eval: ["read", "run"],
  policy: ["read", "update"],
  billing: ["read", "manage"],
  apiKey: ["read", "create", "update", "delete"],
});

export const approver = ac.newRole({
  ...memberAc.statements,
  trace: ["read", "annotate", "ingest"],
  hitl: ["read", "decide", "trigger"],
  eval: ["read", "run"],
  policy: ["read"],
  billing: ["read"],
  apiKey: [],
});

export const viewer = ac.newRole({
  ...memberAc.statements,
  trace: ["read"],
  hitl: ["read"],
  eval: ["read"],
  policy: ["read"],
  billing: ["read"],
  apiKey: [],
});

export const roles = {
  owner,
  admin,
  approver,
  viewer,
};

export type OrgRole = keyof typeof roles;

export type WorkspaceCapability =
  | "trace:read"
  | "trace:annotate"
  | "trace:ingest"
  | "hitl:read"
  | "hitl:decide"
  | "hitl:trigger"
  | "eval:read"
  | "eval:run"
  | "policy:read"
  | "policy:update"
  | "billing:read"
  | "billing:manage"
  | "billing:replay_test"
  | "apiKey:manage"
  | "member:manage";

const ORG_ROLE_CAPABILITIES: Record<OrgRole, ReadonlySet<WorkspaceCapability>> = {
  owner: new Set<WorkspaceCapability>([
    "trace:read",
    "trace:annotate",
    "trace:ingest",
    "hitl:read",
    "hitl:decide",
    "hitl:trigger",
    "eval:read",
    "eval:run",
    "policy:read",
    "policy:update",
    "billing:read",
    "billing:manage",
    "billing:replay_test",
    "apiKey:manage",
    "member:manage",
  ]),
  admin: new Set<WorkspaceCapability>([
    "trace:read",
    "trace:annotate",
    "trace:ingest",
    "hitl:read",
    "hitl:decide",
    "hitl:trigger",
    "eval:read",
    "eval:run",
    "policy:read",
    "policy:update",
    "billing:read",
    "billing:manage",
    "billing:replay_test",
    "apiKey:manage",
    "member:manage",
  ]),
  approver: new Set<WorkspaceCapability>([
    "trace:read",
    "trace:annotate",
    "trace:ingest",
    "hitl:read",
    "hitl:decide",
    "hitl:trigger",
    "eval:read",
    "eval:run",
    "policy:read",
    "billing:read",
  ]),
  viewer: new Set<WorkspaceCapability>([
    "trace:read",
    "hitl:read",
    "eval:read",
    "policy:read",
    "billing:read",
  ]),
};

const SANDBOX_CAPABILITIES: ReadonlySet<WorkspaceCapability> = new Set<WorkspaceCapability>([
  "trace:read",
  "trace:annotate",
  "trace:ingest",
  "hitl:read",
  "hitl:decide",
  "hitl:trigger",
  "eval:read",
  "eval:run",
  "policy:read",
  "policy:update",
  "billing:read",
  "billing:replay_test",
]);

const READONLY_PREVIEW_CAPABILITIES: ReadonlySet<WorkspaceCapability> =
  new Set<WorkspaceCapability>([
    "trace:read",
    "hitl:read",
    "eval:read",
    "policy:read",
    "billing:read",
  ]);

export function normalizeOrgRole(rawRole: string | null | undefined): OrgRole {
  const first = (rawRole ?? "viewer").split(",")[0]?.trim();
  if (first === "owner" || first === "admin" || first === "approver" || first === "viewer") {
    return first;
  }
  return "viewer";
}

export function canOrgRolePerform(role: OrgRole, capability: WorkspaceCapability): boolean {
  return ORG_ROLE_CAPABILITIES[role].has(capability);
}

export function canSandboxPerform(capability: WorkspaceCapability): boolean {
  return SANDBOX_CAPABILITIES.has(capability);
}

export function canReadonlyPreviewPerform(capability: WorkspaceCapability): boolean {
  return READONLY_PREVIEW_CAPABILITIES.has(capability);
}

/**
 * Strictly allows app-internal relative paths only (blocks Open Redirects).
 */
export function sanitizeCallbackUrl(raw: string | null | undefined, fallback = "/"): string {
  if (!raw || typeof raw !== "string") return fallback;
  if (/[\u0000-\u0020\u007f\\]/.test(raw)) return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return fallback;
  }
  try {
    const base = new URL("https://spanrail.invalid");
    const parsed = new URL(trimmed, base);
    if (parsed.origin !== base.origin || parsed.pathname.startsWith("/api/sandbox/bootstrap")) return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
