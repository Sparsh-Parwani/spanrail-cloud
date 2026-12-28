import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { SettingsWorkbench } from "@/components/settings-workbench";
import { requireWorkspaceOrBootstrap } from "@/dal/context";
import { listOrgMembersAndKeys } from "@/dal/settings";
import { loadWorkspaceShellData } from "@/dal/shell";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Settings & Guardrails",
  robots: { index: false, follow: false },
};

export default async function SettingsPage() {
  const workspace = await requireWorkspaceOrBootstrap("/settings");
  const [shellData, initialData] = await Promise.all([
    loadWorkspaceShellData(workspace),
    listOrgMembersAndKeys(workspace),
  ]);

  return (
    <AppShell initialShell={shellData}>
      <SettingsWorkbench
        // The secret status is left out: a changed key would drop a new secret before it is copied.
        key={JSON.stringify([initialData.members, initialData.apiKeys])}
        initialData={initialData}
      />
    </AppShell>
  );
}