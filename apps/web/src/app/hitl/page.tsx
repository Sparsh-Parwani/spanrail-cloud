import { AppShell } from "@/components/app-shell";
import { HitlWorkbench } from "@/components/hitl-workbench";
import { requireWorkspaceOrBootstrap } from "@/dal/context";
import { loadWorkspaceShellData } from "@/dal/shell";

export const dynamic = "force-dynamic";

export default async function HitlQueuePage() {
  const workspace = await requireWorkspaceOrBootstrap("/hitl");
  const shellData = await loadWorkspaceShellData(workspace);

  return (
    <AppShell initialShell={shellData}>
      <HitlWorkbench />
    </AppShell>
  );
}