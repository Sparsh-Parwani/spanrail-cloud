import { AppShell } from "@/components/app-shell";
import { BillingWorkbench } from "@/components/billing-workbench";
import { requireWorkspaceOrBootstrap } from "@/dal/context";
import { getBillingSnapshot } from "@/dal/settings";
import { loadWorkspaceShellData } from "@/dal/shell";

export const dynamic = "force-dynamic";

export default async function BillingPage() {
  const workspace = await requireWorkspaceOrBootstrap("/billing");
  const [shellData, snapshot] = await Promise.all([
    loadWorkspaceShellData(workspace),
    getBillingSnapshot(workspace),
  ]);

  return (
    <AppShell initialShell={shellData}>
      <BillingWorkbench snapshot={snapshot} />
    </AppShell>
  );
}