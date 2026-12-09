import { AppShell } from "@/components/app-shell";
import { EvalsWorkbench } from "@/components/evals-workbench";
import { requireWorkspaceOrBootstrap } from "@/dal/context";
import { listEvalRuns } from "@/dal/evals";
import { loadWorkspaceShellData } from "@/dal/shell";

export const dynamic = "force-dynamic";

export default async function EvalsPage() {
  const workspace = await requireWorkspaceOrBootstrap("/evals");
  const [shellData, initialRuns] = await Promise.all([
    loadWorkspaceShellData(workspace),
    listEvalRuns(workspace, 20),
  ]);

  return (
    <AppShell initialShell={shellData}>
      <EvalsWorkbench initialRuns={initialRuns} />
    </AppShell>
  );
}