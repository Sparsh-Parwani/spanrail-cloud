import { AppShell } from "@/components/app-shell";
import { EvalsWorkbench } from "@/components/evals-workbench";
import { requireWorkspaceOrBootstrap } from "@/dal/context";
import { listCustomEvalCases } from "@/dal/eval-cases";
import { listEvalRuns } from "@/dal/evals";
import { loadWorkspaceShellData } from "@/dal/shell";

export const dynamic = "force-dynamic";

export default async function EvalsPage() {
  const workspace = await requireWorkspaceOrBootstrap("/evals");
  const [shellData, initialRuns, customCases] = await Promise.all([
    loadWorkspaceShellData(workspace),
    listEvalRuns(workspace, 20),
    listCustomEvalCases(workspace),
  ]);

  return (
    <AppShell initialShell={shellData}>
      <EvalsWorkbench key={JSON.stringify([initialRuns.map((run) => run.id), customCases.map((item) => item.id)])} initialRuns={initialRuns} initialCustomCases={customCases} />
    </AppShell>
  );
}