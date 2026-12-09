"use client";

import { Switch } from "@base-ui/react/switch";
import { Tooltip } from "@base-ui/react/tooltip";
import {
  Activity,
  AlertTriangle,
  Code2,
  CreditCard,
  FlaskConical,
  Loader2,
  LogIn,
  Play,
  Search,
  Settings,
  ShieldAlert,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CommandPalette } from "@/components/command-palette";
import {
  useWorkspaceLive,
  WorkspaceLiveProvider,
} from "@/components/workspace-live-context";
import type { WorkspaceShellData } from "@/dal/shell";
import { formatInt } from "@/lib/format";

function SpanrailLogoMark({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="2"
        y="3"
        width="20"
        height="18"
        rx="4"
        stroke="#4cc0e6"
        strokeWidth="1.75"
      />
      <path d="M6 8.5h7" stroke="#f0f5f7" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M9 12.5h9" stroke="#2ea8d1" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M6 16.5h5" stroke="#f2994a" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

const NAV_ITEMS = [
  { href: "/", label: "Traces", icon: Activity, mobileDock: true },
  { href: "/hitl", label: "HITL", fullLabel: "HITL queue", icon: ShieldAlert, mobileDock: true },
  { href: "/evals", label: "Evals", fullLabel: "Prompt-diff evals", icon: FlaskConical, mobileDock: true },
  { href: "/sdk", label: "SDK", fullLabel: "SDK quickstart", icon: Code2, mobileDock: true },
  { href: "/billing", label: "Billing", fullLabel: "Metered billing", icon: CreditCard, mobileDock: false },
  { href: "/settings", label: "Settings", fullLabel: "Settings", icon: Settings, mobileDock: true },
] as const;

function QuickPolicyRow({
  label,
  checked,
  disabled,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-[36px] cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 text-[12px] text-[var(--ink-secondary)] [@media(hover:hover)]:hover:text-[var(--ink-primary)]">
      <span>{label}</span>
      <Switch.Root
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        className="relative inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hover)] bg-[var(--bg-subtle)] transition-colors data-[checked]:border-[var(--accent-brand)] data-[checked]:bg-[var(--accent-brand)] disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Switch.Thumb className="block h-3 w-3 translate-x-0.5 rounded-full bg-[var(--ink-primary)] transition-transform data-[checked]:translate-x-3.5 data-[checked]:bg-[var(--accent-brand-ink)]" />
      </Switch.Root>
    </label>
  );
}

function AppShellInner({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {
    shell,
    pendingCount,
    sseStatus,
    policy,
    isRunningAgent,
    runDemoAgent,
    togglePolicyField,
    setCommandOpen,
  } = useWorkspaceLive();

  const isSandbox = shell.workspace.kind === "sandbox";
  const canEditPolicy =
    shell.workspace.kind === "sandbox" ||
    shell.workspace.role === "owner" ||
    shell.workspace.role === "admin";

  const canTriggerAgent =
    shell.workspace.kind === "sandbox" || shell.workspace.role !== "viewer";

  const quotaPct = Math.min(
    1,
    shell.quota.limit > 0 ? shell.quota.used / shell.quota.limit : 0
  );

  return (
    <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      {/* Non-blocking ephemeral sandbox banner */}
      {isSandbox ? (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] px-3 py-1.5 text-[12px] sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-brand)]" aria-hidden="true" />
            <p className="truncate text-[var(--ink-secondary)]">
              <span className="font-medium text-[var(--ink-primary)]">Ephemeral sandbox</span>
              <span className="hidden sm:inline"> · 24h TTL · Isolated per-visitor workspace</span>
            </p>
          </div>
          <Link
            href="/sign-in"
            className="inline-flex shrink-0 items-center gap-1.5 rounded px-2 py-0.5 font-medium text-[var(--accent-brand-text)] [@media(hover:hover)]:hover:bg-[var(--bg-subtle)]"
          >
            <LogIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Sign in for orgs &amp; API keys</span>
          </Link>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop Sidebar (>= 1024px) */}
        <aside
          aria-label="Workspace navigation"
          className="hidden w-[228px] shrink-0 flex-col border-r border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] lg:flex"
        >
          <div className="flex h-[48px] items-center justify-between border-b border-[var(--border-whisper)] px-3.5">
            <Link href="/" className="flex items-center gap-2.5">
              <SpanrailLogoMark className="h-5 w-5 shrink-0" />
              <span translate="no" className="text-[14px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
                Spanrail
              </span>
            </Link>
            <span className="rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
              {shell.workspace.kind === "org" ? shell.workspace.role : "sandbox"}
            </span>
          </div>

          <div className="border-b border-[var(--border-whisper)] px-3 py-2.5">
            <p className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
              {shell.workspace.kind === "org"
                ? shell.workspace.orgName
                : `Sandbox ${shell.workspace.sandboxId.slice(0, 8)}`}
            </p>
            <p className="truncate font-mono text-[11px] text-[var(--ink-muted)]">
              {shell.workspace.kind === "org" ? shell.workspace.userEmail : "10,000-row ledger active"}
            </p>
          </div>

          <nav className="flex-1 overflow-y-auto px-2 py-2.5" aria-label="Primary sections">
            <ul className="space-y-0.5">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                const label = "fullLabel" in item ? item.fullLabel : item.label;

                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={
                        active
                          ? "flex min-h-[44px] items-center justify-between rounded-md bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[13px] font-medium text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-9"
                          : "flex min-h-[44px] items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] text-[var(--ink-secondary)] [@media(hover:hover)]:hover:bg-[var(--bg-raised)] [@media(hover:hover)]:hover:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-9"
                      }
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon
                          className={
                            active
                              ? "h-4 w-4 shrink-0 text-[var(--accent-brand-text)]"
                              : "h-4 w-4 shrink-0 text-[var(--ink-secondary)]"
                          }
                          aria-hidden="true"
                        />
                        <span>{label}</span>
                      </span>
                      {item.href === "/hitl" && pendingCount > 0 ? (
                        <span className="tabular-telemetry rounded bg-[var(--accent-spark-badge-bg)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--accent-spark)]">
                          {pendingCount}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>

            {/* Quick guardrail toggles */}
            <div className="mt-5 border-t border-[var(--border-whisper)] pt-3">
              <div className="mb-1.5 flex items-center justify-between px-1.5">
                <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                  Guardrail policies
                </span>
                {policy.simFailureMode ? (
                  <span className="inline-flex items-center gap-1 rounded bg-[var(--status-fail-badge-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--status-fail)]">
                    <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>503</span>
                  </span>
                ) : null}
              </div>
              <QuickPolicyRow
                label="PII redaction"
                checked={policy.piiRedactionEnabled}
                disabled={!canEditPolicy}
                onCheckedChange={(v) => void togglePolicyField("piiRedactionEnabled", v)}
              />
              <QuickPolicyRow
                label="Loop breaker"
                checked={policy.loopBreakerEnabled}
                disabled={!canEditPolicy}
                onCheckedChange={(v) => void togglePolicyField("loopBreakerEnabled", v)}
              />
              <QuickPolicyRow
                label="Semantic cache"
                checked={policy.semanticCacheEnabled}
                disabled={!canEditPolicy}
                onCheckedChange={(v) => void togglePolicyField("semanticCacheEnabled", v)}
              />
            </div>
          </nav>

          {/* Bottom trace quota bar */}
          <div className="border-t border-[var(--border-whisper)] p-3">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--ink-muted)]">{shell.quota.label}</span>
              <span className="tabular-telemetry font-mono text-[var(--ink-secondary)]">
                {formatInt(shell.quota.used)} / {formatInt(shell.quota.limit)}
              </span>
            </div>
            <div
              className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
              aria-hidden="true"
            >
              <div
                className="h-full origin-left rounded-full bg-[var(--accent-brand)] transition-transform duration-200"
                style={{ transform: `scaleX(${Math.max(0.02, quotaPct)})` }}
              />
            </div>
          </div>
        </aside>

        {/* Tablet Icon Rail (768px - 1023px) */}
        <Tooltip.Provider delay={180}>
          <aside
            aria-label="Compact workspace navigation"
            className="hidden w-[64px] shrink-0 flex-col items-center border-r border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] py-2 md:flex lg:hidden"
          >
            <Link
              href="/"
              aria-label="Spanrail home"
              className="mb-3 flex h-[44px] w-[44px] items-center justify-center rounded-lg [@media(hover:hover)]:hover:bg-[var(--bg-subtle)]"
            >
              <SpanrailLogoMark className="h-5 w-5" />
            </Link>
            <nav className="flex flex-1 flex-col items-center gap-1" aria-label="Tablet sections">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                const fullLabel = "fullLabel" in item ? item.fullLabel : item.label;
                return (
                  <Tooltip.Root key={item.href}>
                    <Tooltip.Trigger
                      render={
                        <Link
                          href={item.href}
                          aria-label={fullLabel}
                          aria-current={active ? "page" : undefined}
                          className={
                            active
                              ? "relative flex h-[44px] w-[44px] items-center justify-center rounded-lg bg-[var(--bg-subtle)] text-[var(--accent-brand-text)]"
                              : "relative flex h-[44px] w-[44px] items-center justify-center rounded-lg text-[var(--ink-secondary)] [@media(hover:hover)]:hover:bg-[var(--bg-raised)] [@media(hover:hover)]:hover:text-[var(--ink-primary)]"
                          }
                        />
                      }
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      {item.href === "/hitl" && pendingCount > 0 ? (
                        <span className="tabular-telemetry absolute right-1 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--accent-spark)] px-1 font-mono text-[10px] font-semibold text-[var(--accent-brand-ink)]">
                          {pendingCount}
                        </span>
                      ) : null}
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Positioner side="right" sideOffset={8}>
                        <Tooltip.Popup className="z-50 rounded-md border border-[var(--border-hover)] bg-[var(--bg-surface-solid)] px-2.5 py-1 text-[12px] text-[var(--ink-primary)]">
                          {fullLabel}
                        </Tooltip.Popup>
                      </Tooltip.Positioner>
                    </Tooltip.Portal>
                  </Tooltip.Root>
                );
              })}
            </nav>
          </aside>
        </Tooltip.Provider>

        {/* Main Content Column */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* Top Command Bar (Phone 52px / Desktop 48px) */}
          <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] px-3 md:h-[48px] md:px-4">
            <div className="flex min-w-0 items-center gap-2.5">
              {/* Mobile logo mark */}
              <Link href="/" className="flex items-center gap-2 md:hidden" aria-label="Spanrail traces">
                <SpanrailLogoMark className="h-5 w-5 shrink-0" />
                <span translate="no" className="text-[14px] font-semibold tracking-[-0.02em]">
                  Spanrail
                </span>
              </Link>

              {/* Desktop / Tablet Command Palette Trigger */}
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="hidden min-h-[44px] w-[260px] items-center justify-between gap-2 rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 text-[12px] text-[var(--ink-secondary)] [@media(hover:hover)]:hover:border-[var(--border-hover)] [@media(hover:hover)]:hover:text-[var(--ink-primary)] md:inline-flex lg:w-[320px] [@media(pointer:fine)]:min-h-8"
              >
                <span className="flex items-center gap-2 truncate">
                  <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Search views or run action…</span>
                </span>
                <kbd className="rounded border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                  ⌘K
                </kbd>
              </button>

              {/* Live SSE connection telemetry pill */}
              <span
                className="hidden items-center gap-1.5 rounded border border-[var(--border-whisper)] bg-[var(--bg-canvas)] px-2 py-1 font-mono text-[11px] text-[var(--ink-secondary)] xl:inline-flex"
                aria-live="polite"
              >
                <span
                  className={
                    sseStatus === "live"
                      ? "h-1.5 w-1.5 rounded-full bg-[var(--status-pass)]"
                      : "h-1.5 w-1.5 rounded-full bg-[var(--accent-spark)]"
                  }
                  aria-hidden="true"
                />
                <span>{sseStatus === "live" ? "HITL SSE live" : "SSE syncing…"}</span>
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {/* Mobile Search trigger (44x44) */}
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                aria-label="Open command palette"
                className="inline-flex h-[44px] w-[44px] items-center justify-center rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)] md:hidden"
              >
                <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>

              {/* Primary CTA: Run HITL Agent (with Alt+R proximity hint on desktop) */}
              <button
                type="button"
                disabled={isRunningAgent || !canTriggerAgent}
                onClick={() => void runDemoAgent("refund_1420")}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-md bg-[var(--accent-brand)] px-3 text-[13px] font-semibold text-[var(--accent-brand-ink)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 [@media(hover:hover)]:hover:bg-[var(--accent-brand-hover)] [@media(pointer:fine)]:min-h-8"
              >
                {isRunningAgent ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
                ) : (
                  <Play className="h-3.5 w-3.5 shrink-0 fill-current" aria-hidden="true" />
                )}
                <span>{isRunningAgent ? "Running…" : "Run HITL agent"}</span>
                <kbd className="hidden rounded bg-[rgba(5,11,15,0.2)] px-1 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-brand-ink)] lg:inline-block">
                  Alt+R
                </kbd>
              </button>
            </div>
          </header>

          {/* Route Viewport */}
          <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden pb-[calc(56px+env(safe-area-inset-bottom))] md:pb-0">
            {children}
          </main>
        </div>
      </div>

      {/* Phone Fixed Thumb-Zone Bottom Dock (< 768px) */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-40 grid h-[calc(56px+env(safe-area-inset-bottom))] grid-cols-5 border-t border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {NAV_ITEMS.filter((i) => i.mobileDock).map((item) => {
          const Icon = item.icon;
          const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={
                active
                  ? "relative flex min-h-[44px] flex-col items-center justify-center gap-1 text-[11px] font-medium text-[var(--accent-brand-text)]"
                  : "relative flex min-h-[44px] flex-col items-center justify-center gap-1 text-[11px] text-[var(--ink-secondary)]"
              }
            >
              <span className="relative inline-flex">
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                {item.href === "/hitl" && pendingCount > 0 ? (
                  <span className="tabular-telemetry absolute -right-3 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--accent-spark)] px-1 font-mono text-[10px] font-semibold text-[var(--accent-brand-ink)]">
                    {pendingCount}
                  </span>
                ) : null}
              </span>
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <CommandPalette />
    </div>
  );
}

export function AppShell({
  initialShell,
  children,
}: {
  initialShell: WorkspaceShellData;
  children: React.ReactNode;
}) {
  return (
    <WorkspaceLiveProvider initialShell={initialShell}>
      <AppShellInner>{children}</AppShellInner>
    </WorkspaceLiveProvider>
  );
}