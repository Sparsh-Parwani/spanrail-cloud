import { AppShell } from "@/components/app-shell";
import { SdkQuickstart } from "@/components/sdk-quickstart";
import { requireWorkspaceOrBootstrap } from "@/dal/context";
import { loadWorkspaceShellData } from "@/dal/shell";

export const dynamic = "force-dynamic";

export default async function SdkPage() {
  const workspace = await requireWorkspaceOrBootstrap("/sdk");
  const shellData = await loadWorkspaceShellData(workspace);

  return (
    <AppShell initialShell={shellData}>
      <SdkQuickstart />
    </AppShell>
  );
}