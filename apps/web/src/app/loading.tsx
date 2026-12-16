export default function LoadingWorkspace() {
  return <main aria-busy="true" className="min-h-[100dvh] bg-[var(--bg-canvas)] p-6 text-[var(--ink-primary)]"><p role="status" className="text-[14px]">Loading your workspace…</p><p className="mt-2 text-[13px] text-[var(--ink-secondary)]">Preparing saved traces and review state.</p><div aria-hidden="true" className="mt-6 h-48 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)]" /></main>;
}
