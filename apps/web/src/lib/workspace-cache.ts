import type { WorkspaceShellData } from "@/dal/shell";

export function workspaceCacheScope(workspace: WorkspaceShellData["workspace"]): string {
  return workspace.kind === "org"
    ? `org:${workspace.orgId}:${workspace.userEmail}:${workspace.role}`
    : `sandbox:${workspace.sandboxId}`;
}
