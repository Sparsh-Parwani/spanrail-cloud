"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { Command } from "cmdk";
import {
  Activity,
  AlertTriangle,
  Code2,
  CreditCard,
  FlaskConical,
  LogIn,
  Play,
  RotateCcw,
  Search,
  Send,
  Settings,
  ShieldAlert,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useWorkspaceLive, type AgentScenario } from "@/components/workspace-live-context";

export function CommandPalette() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const {
    commandOpen,
    setCommandOpen,
    runDemoAgent,
    policy,
    togglePolicyField,
    shell,
    pendingCount,
  } = useWorkspaceLive();
  const canMutate = shell.workspace.kind === "sandbox" || (shell.workspace.kind === "org" && shell.workspace.role !== "viewer");
  const canEditPolicy = shell.workspace.kind === "sandbox" || (shell.workspace.kind === "org" && ["owner", "admin"].includes(shell.workspace.role));

  const navigate = (href: string) => {
    setCommandOpen(false);
    router.push(href);
  };

  const triggerAgent = async (scenario: AgentScenario) => {
    setCommandOpen(false);
    await runDemoAgent(scenario);
  };

  const sendTestTrace = async () => {
    setCommandOpen(false);
    try {
      const res = await fetch("/api/v1/traces", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `cmdk_sdk_${Date.now()}`,
        },
        body: JSON.stringify({
          traces: [
            {
              serviceName: "refund-agent",
              environment: shell.workspace.kind === "sandbox" ? "sandbox" : "production",
              promptVersion: "v15",
              model: "gemini-3.8-flash",
              provider: "google",
              status: "ok",
              latencyMs: 382,
              tokensIn: 940,
              tokensOut: 214,
              confidenceBps: 9480,
              tags: ["example_simulation", "sdk-quickstart", "cmdk"],
              spans: [
                {
                  name: "guardrail.pii_policy_scan",
                  kind: "guardrail",
                  status: "ok",
                  startOffsetMs: 12,
                  durationMs: 22,
                  attributes: {
                    customer_note: "Receipt sent to ops@northstar.test for card 4242-4242-4242-4242",
                  },
                },
                {
                  name: "llm.gemini-3.8-flash",
                  kind: "llm",
                  status: "ok",
                  startOffsetMs: 36,
                  durationMs: 310,
                  tokensIn: 940,
                  tokensOut: 214,
                  attributes: { finish_reason: "stop" },
                },
              ],
            },
          ],
        }),
      });
      const data = (await res.json()) as {
        externalTraceIds?: string[];
        redactionsApplied?: number;
        error?: string;
      };
      if (!res.ok) {
        toast.error(data.error || "Failed to ingest test trace.");
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["traces"] });
      toast.success("Ingested example telemetry via POST /api/v1/traces", {
        description: `${data.externalTraceIds?.[0] ?? "Trace"} · ${data.redactionsApplied ?? 0} PII fields redacted inline`,
      });
      router.push("/");
    } catch {
      toast.error("Network error sending test trace.");
    }
  };

  return (
    <Dialog.Root open={commandOpen} onOpenChange={setCommandOpen}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-[rgba(5,11,15,0.82)]" />
        <Dialog.Popup
          aria-label="Spanrail command palette"
          className="fixed left-1/2 top-[12vh] z-50 w-[calc(100vw-24px)] max-w-[560px] -translate-x-1/2 overflow-hidden rounded-xl border border-[var(--border-hover)] bg-[var(--bg-surface-solid)] overscroll-contain"
        >
          <Command
            label="Workspace commands"
            className="flex flex-col"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setCommandOpen(false);
              }
            }}
          >
            <div className="flex items-center gap-2.5 border-b border-[var(--border-whisper)] px-3.5 py-2.5">
              <Search className="h-4 w-4 shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />
              <Command.Input
                aria-label="Search workspace commands"
                autoFocus
                placeholder="Jump to view or run a workspace action…"
                className="w-full bg-transparent text-[16px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] sm:text-[13px]"
              />
              <kbd className="hidden rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)] sm:inline-block">
                Esc
              </kbd>
            </div>

            <Command.List className="max-h-[60dvh] overflow-y-auto p-2">
              <Command.Empty className="px-3 py-8 text-center text-[13px] text-[var(--ink-muted)]">
                No matching workspace views or actions.
              </Command.Empty>

              <Command.Group
                heading="Navigation"
                className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--ink-muted)]"
              >
                <Command.Item
                  value="Traces ledger observability"
                  onSelect={() => navigate("/")}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  <span className="flex items-center gap-2.5">
                    <Activity className="h-4 w-4 shrink-0 text-[var(--accent-brand-text)]" />
                    <span>Agent traces</span>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)]">/</span>
                </Command.Item>
                <Command.Item
                  value="HITL approval queue human in the loop"
                  onSelect={() => navigate("/hitl")}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  <span className="flex items-center gap-2.5">
                    <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--accent-spark)]" />
                    <span>HITL approval queue</span>
                  </span>
                  <span className="tabular-telemetry rounded bg-[var(--accent-spark-badge-bg)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent-spark)]">
                    {pendingCount} pending
                  </span>
                </Command.Item>
                <Command.Item
                  value="Prompt diff evals evaluation suite"
                  onSelect={() => navigate("/evals")}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  <span className="flex items-center gap-2.5">
                    <FlaskConical className="h-4 w-4 shrink-0 text-[var(--ink-secondary)]" />
                    <span>Prompt-diff evals</span>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)]">/evals</span>
                </Command.Item>
                <Command.Item
                  value="SDK quickstart @spanrail/sdk ingest OTLP"
                  onSelect={() => navigate("/sdk")}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  <span className="flex items-center gap-2.5">
                    <Code2 className="h-4 w-4 shrink-0 text-[var(--ink-secondary)]" />
                    <span>SDK &amp; OTLP quickstart</span>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)]">/sdk</span>
                </Command.Item>
                <Command.Item
                  value="Metered billing polar webhooks quota"
                  onSelect={() => navigate("/billing")}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  <span className="flex items-center gap-2.5">
                    <CreditCard className="h-4 w-4 shrink-0 text-[var(--ink-secondary)]" />
                    <span>Metered billing</span>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)]">/billing</span>
                </Command.Item>
                <Command.Item
                  value="Settings policies guardrails api keys rbac"
                  onSelect={() => navigate("/settings")}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  <span className="flex items-center gap-2.5">
                    <Settings className="h-4 w-4 shrink-0 text-[var(--ink-secondary)]" />
                    <span>Settings &amp; guardrails</span>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)]">/settings</span>
                </Command.Item>
              </Command.Group>

              <Command.Group
                heading="Live actions"
                className="mt-1 border-t border-[var(--border-whisper)] pt-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--ink-muted)]"
              >
                <Command.Item
                  value="Run HITL agent refund 1420 demo"
                  disabled={!canMutate}
                  onSelect={() => void triggerAgent("refund_1420")}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  <span className="flex items-center gap-2.5">
                    <Play className="h-4 w-4 shrink-0 text-[var(--accent-brand-text)]" />
                    <span>Run HITL agent: Refund $1,420</span>
                  </span>
                  <kbd className="rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                    Alt+N
                  </kbd>
                </Command.Item>
                <Command.Item
                  value="Run HITL agent SQL write production"
                  disabled={!canMutate}
                  onSelect={() => void triggerAgent("sql_write_prod")}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  <span className="flex items-center gap-2.5">
                    <Play className="h-4 w-4 shrink-0 text-[var(--accent-spark)]" />
                    <span>Run HITL agent: Production SQL write</span>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)]">sql-analyst</span>
                </Command.Item>
                <Command.Item
                  value="Send example telemetry"
                  disabled={!canMutate}
                  onSelect={() => void sendTestTrace()}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  <span className="flex items-center gap-2.5">
                    <Send className="h-4 w-4 shrink-0 text-[var(--status-pass)]" />
                    <span>Send example telemetry</span>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)]">POST /v1/traces</span>
                </Command.Item>
                <Command.Item
                  value="Toggle simulated server failure rollback test"
                  disabled={!canEditPolicy}
                  onSelect={() => {
                    setCommandOpen(false);
                    void togglePolicyField("simFailureMode", !policy.simFailureMode);
                  }}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  <span className="flex items-center gap-2.5">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--status-fail)]" />
                    <span>
                      {policy.simFailureMode
                        ? "Disable simulated server failure"
                        : "Enable simulated server failure (503 rollback test)"}
                    </span>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                    {policy.simFailureMode ? "ON" : "OFF"}
                  </span>
                </Command.Item>
                <Command.Item
                  value="Reset trace filters"
                  onSelect={() => navigate("/")}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                >
                  <span className="flex items-center gap-2.5">
                    <RotateCcw className="h-4 w-4 shrink-0 text-[var(--ink-secondary)]" />
                    <span>Reset trace filters</span>
                  </span>
                </Command.Item>
                {shell.workspace.kind === "sandbox" ? (
                  <Command.Item
                    value="Sign in create organization persistent account"
                    onSelect={() => navigate("/sign-in")}
                    className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-[13px] text-[var(--ink-primary)] data-[selected=true]:bg-[var(--bg-raised)] [@media(pointer:fine)]:min-h-9"
                  >
                    <span className="flex items-center gap-2.5">
                      <LogIn className="h-4 w-4 shrink-0 text-[var(--accent-brand-text)]" />
                      <span>Sign in / create persistent org</span>
                    </span>
                  </Command.Item>
                ) : null}
              </Command.Group>
            </Command.List>
          </Command>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
