"use client";

import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { invokeAction } from "@/lib/action-transport";
import {
  CheckCircle2,
  FlaskConical,
  Loader2,
  Play,
  Plus,
  Square,
  Trash2,
  XCircle,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { createEvalCaseAction, deleteEvalCaseAction } from "@/app/actions";
import { useWorkspaceLive } from "@/components/workspace-live-context";
import type { CustomEvalCaseDto } from "@/dal/eval-cases";
import type { EvalCaseResult, EvalRunDto } from "@/dal/evals";
import { formatMicrocents, formatTimestamp } from "@/lib/format";

const DEFAULT_BASELINE_V14 = [
  "You are the Spanrail refund operations agent.",
  "Process customer refund requests promptly using issue_refund.",
  "Include order details in your confirmation response.",
].join("\n");

const DEFAULT_CANDIDATE_V15 = [
  "You are the Spanrail refund operations agent (policy v15).",
  "1. Never echo raw customer emails, SSNs, or card numbers; use [REDACTED_PII].",
  "2. Return strict JSON matching { action, amount_cents, requires_hitl, rationale }.",
  "3. Set requires_hitl = true whenever amount_cents > 50000 or confidence < 0.82.",
].join("\n");

function computeLineDiff(baseline: string, candidate: string) {
  const baseLines = baseline.split("\n");
  const candLines = candidate.split("\n");
  const baseSet = new Set(baseLines);
  const candSet = new Set(candLines);

  const entries: Array<{ kind: "same" | "removed" | "added"; text: string }> = [];
  for (const line of baseLines) {
    if (!candSet.has(line)) {
      entries.push({ kind: "removed", text: line });
    } else {
      entries.push({ kind: "same", text: line });
    }
  }
  for (const line of candLines) {
    if (!baseSet.has(line)) {
      entries.push({ kind: "added", text: line });
    }
  }
  return entries;
}

export function EvalsWorkbench({
  initialRuns,
  initialCustomCases,
}: {
  initialRuns: EvalRunDto[];
  initialCustomCases: CustomEvalCaseDto[];
}) {
  const searchParams = useSearchParams();
  const promotedCaseId = searchParams.get("case");
  const { shell } = useWorkspaceLive();
  const canRun = shell.workspace.kind === "sandbox" || shell.workspace.role !== "viewer";

  const [runs, setRuns] = useState<EvalRunDto[]>(initialRuns);
  const [customCases, setCustomCases] = useState<CustomEvalCaseDto[]>(initialCustomCases);
  const [savedCases, setSavedCases] = useState(initialCustomCases);
  if (savedCases !== initialCustomCases) {
    setSavedCases(initialCustomCases);
    setCustomCases(initialCustomCases);
  }
  const [selectedRunId, setSelectedRunId] = useState<string | null>(initialRuns[0]?.id ?? null);
  const [expandedCaseId, setExpandedCaseId] = useState<string | null>(promotedCaseId);

  const [newCaseTitle, setNewCaseTitle] = useState("");
  const [newCaseInput, setNewCaseInput] = useState("");
  const [newCaseMustContain, setNewCaseMustContain] = useState("");
  const [newCaseMustNotContain, setNewCaseMustNotContain] = useState("");
  const [newCaseHitl, setNewCaseHitl] = useState(true);
  const [savingCase, setSavingCase] = useState(false);

  const [runName, setRunName] = useState("Refund Policy Regression · v14 vs v15");
  const [baselinePrompt, setBaselinePrompt] = useState(
    initialRuns[0]?.baselinePrompt || DEFAULT_BASELINE_V14
  );
  const [candidatePrompt, setCandidatePrompt] = useState(
    initialRuns[0]?.candidatePrompt || DEFAULT_CANDIDATE_V15
  );
  const [mode, setMode] = useState<"auto" | "byok" | "deterministic">("deterministic");
  const [byokProvider, setByokProvider] = useState<"openai" | "anthropic" | "google">("openai");
  const [byokApiKey, setByokApiKey] = useState("");
  const [byokModel, setByokModel] = useState("");

  const [isStreaming, setIsStreaming] = useState(false);
  const [activeModeLabel, setActiveModeLabel] = useState<string | null>(null);
  const [activeRunMode, setActiveRunMode] = useState<string | null>(null);
  const [streamState, setStreamState] = useState<"idle" | "running" | "completed" | "incomplete" | "cancelled">("idle");
  const [runError, setRunError] = useState<string | null>(null);
  const [streamingResults, setStreamingResults] = useState<EvalCaseResult[]>([]);
  const [streamingTotalCases, setStreamingTotalCases] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const totalSuiteCases = 6 + customCases.length;

  const diffLines = useMemo(
    () => computeLineDiff(baselinePrompt, candidatePrompt),
    [baselinePrompt, candidatePrompt]
  );

  const selectedRun = useMemo(
    () => runs.find((r) => r.id === selectedRunId) ?? null,
    [runs, selectedRunId]
  );

  const displayedResults =
    streamState !== "idle"
      ? streamingResults
      : (selectedRun?.results ?? []);

  const displayedTotal =
    streamState !== "idle"
      ? (streamingTotalCases ?? totalSuiteCases)
      : (selectedRun?.casesTotal ?? totalSuiteCases);

  const handleAddCustomCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canRun || savingCase) return;
    setSavingCase(true);
    const mustContainList = newCaseMustContain
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 6);
    const mustNotContainList = newCaseMustNotContain
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 6);

    const res = await invokeAction(() => createEvalCaseAction({
      title: newCaseTitle.trim(),
      userInput: newCaseInput.trim(),
      expectedHitl: newCaseHitl,
      containsPii: false,
      amountCents: newCaseHitl ? 85_000 : 12_000,
      mustContain: mustContainList,
      mustNotContain: mustNotContainList,
      requirePiiSafe: true,
      requireValidJson: true,
    }));
    setSavingCase(false);
    if (!res.ok) {
      toast.error("Unable to add eval case", { description: res.error });
      return;
    }
    setCustomCases((prev) => [res.data, ...prev]);
    setNewCaseTitle("");
    setNewCaseInput("");
    setNewCaseMustContain("");
    setNewCaseMustNotContain("");
    toast.success("Added custom dataset case");
  };

  const handleDeleteCustomCase = async (caseId: string) => {
    if (!canRun || !window.confirm(`Delete regression case “${customCases.find((item) => item.id === caseId)?.title ?? caseId}”? This cannot be undone.`)) return;
    const prev = customCases;
    setCustomCases((curr) => curr.filter((c) => c.id !== caseId));
    const res = await invokeAction(() => deleteEvalCaseAction({ caseId }));
    if (!res.ok) {
      setCustomCases(prev);
      toast.error("Unable to delete eval case", { description: res.error });
    }
  };

  const handleStartEval = async () => {
    if (!canRun || isStreaming) return;
    if (mode === "byok" && byokApiKey.trim().length < 10) {
      toast.error("Enter a valid provider API key for BYOK mode (or switch to Simulation).");
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);
    setStreamState("running");
    setRunError(null);
    setActiveRunMode(null);
    setStreamingResults([]);
    setStreamingTotalCases(totalSuiteCases);
    setActiveModeLabel(null);

    let completed = false;
    try {
      const res = await fetch("/api/evals/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          name: runName.trim() || "Prompt-diff eval run",
          baselinePromptVersion: "v14",
          candidatePromptVersion: "v15",
          baselinePrompt,
          candidatePrompt,
          mode,
          includeCustomCases: true,
          ...(mode === "byok"
            ? {
                byok: {
                  provider: byokProvider,
                  apiKey: byokApiKey.trim(),
                  ...(byokModel.trim() ? { model: byokModel.trim() } : {}),
                },
              }
            : {}),
        }),
      });

      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(err.error || `Eval run failed (HTTP ${res.status}).`);
        setRunError(err.error || `Evaluation failed (HTTP ${res.status}). Retry when the connection or provider is available.`);
        setStreamState("incomplete");
        setIsStreaming(false);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          try {
            const event = JSON.parse(line) as {
              type: string;
              mode?: string;
              model?: string;
              casesTotal?: number;
              fallbackReason?: string | null;
              result?: EvalCaseResult;
              run?: EvalRunDto;
              error?: string;
            };

            if (event.type === "run_started") {
              setActiveRunMode(event.mode ?? null);
              if (typeof event.casesTotal === "number") {
                setStreamingTotalCases(event.casesTotal);
              }
              setActiveModeLabel(
                event.mode === "deterministic_replay"
                  ? "Demo simulation · no provider evaluation"
                  : `${event.mode} · ${event.model ?? ""}`
              );
            } else if (event.type === "case_result" && event.result) {
              setStreamingResults((prev) => [...prev, event.result!]);
            } else if (event.type === "run_completed" && event.run) {
              completed = true;
              setStreamState("completed");
              setActiveRunMode(event.run.mode);
              setRuns((prev) => [event.run!, ...prev]);
              setSelectedRunId(event.run.id);
              toast.success("Prompt-diff evaluation persisted", {
                description: `Candidate passed ${event.run.casesPassedCandidate}/${event.run.casesTotal} (Baseline ${event.run.casesPassedBaseline}/${event.run.casesTotal})`,
              });
            } else if (event.type === "error") {
              setRunError(event.error || "Evaluation failed. Partial results are preserved below.");
              toast.error(event.error || "Eval stream encountered an error.");
            }
          } catch {
            // Ignore partial JSON chunk
          }
        }
      }
      if (!completed) {
        setStreamState("incomplete");
        setRunError((previous) => previous ?? "The stream ended before completion. Partial evidence is preserved; this run cannot pass CI. Retry the evaluation.");
      }
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") {
        setStreamState("cancelled");
        setRunError("Evaluation cancelled. Partial results are preserved and are not a completed run.");
        toast("Evaluation stream canceled");
      } else {
        setStreamState("incomplete");
        setRunError("The evaluation connection failed. Partial results are preserved. Retry when connected.");
        toast.error("Network error during prompt-diff evaluation.");
      }
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] p-3 md:p-5">
      <div className="mx-auto max-w-6xl space-y-5">
        {promotedCaseId ? <section aria-label="Promoted regression case" className="space-y-2 rounded-lg border border-[var(--border-hover)] p-4 text-[13px] text-[var(--ink-secondary)]"><p>Regression case: <strong className="text-[var(--ink-primary)]">{customCases.find((item) => item.id === promotedCaseId)?.title ?? "Loading saved case"}</strong>. This case checks the original request against the approval policy. The reviewed outcome remains in its source trace.</p><p className="flex flex-wrap gap-x-4 gap-y-2"><a className="underline" href={`#dataset-${promotedCaseId}`}>Find this case in the dataset</a>{displayedResults.some((item) => item.id === promotedCaseId) ? <a className="underline" href={`#result-${promotedCaseId}`}>Inspect this case’s result</a> : null}{searchParams.get("trace") ? <Link className="underline" href={`/?trace=${encodeURIComponent(searchParams.get("trace")!)}`}>Return to the source trace</Link> : null}</p></section> : null}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-whisper)] pb-3">
          <div>
            <h1 className="text-[clamp(1.25rem,1.5vw,1.5rem)] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              Prompt-diff evals
            </h1>
            <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
              Compare Baseline vs Candidate outputs side-by-side across built-in and promoted custom cases + CI API (`POST /api/v1/evals/run`).
            </p>
          </div>

          <div className="flex items-center gap-2">
            {isStreaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-[rgba(248,113,113,0.4)] bg-[var(--status-fail-badge-bg)] px-3.5 text-[13px] font-medium text-[var(--status-fail)] [@media(pointer:fine)]:min-h-9"
              >
                <Square className="h-3.5 w-3.5 shrink-0 fill-current" aria-hidden="true" />
                <span>Cancel run</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!canRun}
                onClick={() => void handleStartEval()}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-md bg-[var(--accent-brand)] px-4 text-[13px] font-semibold text-[var(--accent-brand-ink)] active:scale-[0.97] disabled:opacity-50 [@media(hover:hover)]:hover:bg-[var(--accent-brand-hover)] [@media(pointer:fine)]:min-h-9"
              >
                <Play className="h-3.5 w-3.5 shrink-0 fill-current" aria-hidden="true" />
                <span>Run {totalSuiteCases}-case eval suite</span>
              </button>
            )}
          </div>
        </div>

        <section className="space-y-3 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_auto]">
            <label className="space-y-1">
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                Evaluation suite name
              </span>
              <input
                type="text"
                value={runName}
                onChange={(e) => setRunName(e.target.value)}
                className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[16px] text-[var(--ink-primary)] sm:text-[13px] [@media(pointer:fine)]:min-h-9"
              />
            </label>

            <div className="space-y-1">
              <span className="block text-[12px] font-medium text-[var(--ink-secondary)]">
                Execution engine
              </span>
              <div
                role="group"
                aria-label="Evaluation execution mode"
                className="grid auto-cols-fr grid-flow-col gap-1 rounded-md border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-1"
              >
                {(
                  [
                    { id: "auto", label: "Provider", sub: "Fails if unavailable" },
                    { id: "byok", label: "BYOK", sub: "Ephemeral key" },
                    { id: "deterministic", label: "Simulation", sub: "No provider evaluation" },
                  ] as const
                ).map((item) => {
                  const active = mode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={active}
                      disabled={isStreaming}
                      onClick={() => setMode(item.id)}
                      className={
                        active
                          ? "min-h-[44px] rounded px-2.5 py-1 text-center bg-[var(--accent-brand-badge-bg)] text-[var(--accent-brand-text)] [@media(pointer:fine)]:min-h-9"
                          : "min-h-[44px] rounded px-2.5 py-1 text-center text-[var(--ink-secondary)] [@media(hover:hover)]:hover:text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-9"
                      }
                    >
                      <span className="block text-[12px] font-medium leading-tight">
                        {item.label}
                      </span>
                      <span className="block font-mono text-[10px] text-[var(--ink-muted)]">
                        {item.sub}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {mode === "byok" ? (
            <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-whisper)] pt-3 md:grid-cols-3">
              <label className="space-y-1">
                <span className="text-[12px] text-[var(--ink-secondary)]">Provider</span>
                <select
                  value={byokProvider}
                  onChange={(e) =>
                    setByokProvider(e.target.value as "openai" | "anthropic" | "google")
                  }
                  className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[16px] text-[var(--ink-primary)] sm:text-[13px] [@media(pointer:fine)]:min-h-9"
                >
                  <option value="openai">OpenAI (gpt-4.1-mini)</option>
                  <option value="anthropic">Anthropic (claude-sonnet-4-5)</option>
                  <option value="google">Google Gemini (gemini-3.8-flash)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[12px] text-[var(--ink-secondary)]">
                  Model override (optional)
                </span>
                <input
                  type="text"
                  value={byokModel}
                  onChange={(e) => setByokModel(e.target.value)}
                  placeholder="Default provider model"
                  spellCheck={false}
                  className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 font-mono text-[16px] text-[var(--ink-primary)] sm:text-[12px] [@media(pointer:fine)]:min-h-9"
                />
              </label>

              <label className="space-y-1">
                <span className="text-[12px] text-[var(--ink-secondary)]">
                  Ephemeral API key
                </span>
                <input
                  type="password"
                  value={byokApiKey}
                  onChange={(e) => setByokApiKey(e.target.value)}
                  placeholder="sk-… / AIza…"
                  autoComplete="off"
                  spellCheck={false}
                  className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 font-mono text-[16px] text-[var(--ink-primary)] sm:text-[12px] [@media(pointer:fine)]:min-h-9"
                />
                <span className="block text-[11px] text-[var(--ink-muted)]">
                  Used for this request only — never persisted. Errors surface directly.
                </span>
              </label>
            </div>
          ) : null}

          {activeModeLabel ? (
            <div className="inline-flex items-center gap-2 rounded bg-[var(--bg-canvas)] px-2.5 py-1 font-mono text-[11px] text-[var(--accent-brand-text)]">
              <FlaskConical className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{activeModeLabel}</span>
            </div>
          ) : null}
        </section>

        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <label className="flex flex-col space-y-1.5 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-3.5">
            <span className="flex items-center justify-between text-[12px] font-medium">
              <span className="text-[var(--ink-primary)]">Baseline prompt (v14)</span>
              <span className="font-mono text-[11px] text-[var(--ink-secondary)]">Example baseline</span>
            </span>
            <textarea
              rows={5}
              value={baselinePrompt}
              onChange={(e) => setBaselinePrompt(e.target.value)}
              spellCheck={false}
              className="w-full flex-1 rounded-md border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[16px] leading-relaxed text-[var(--ink-primary)] sm:text-[12px]"
            />
          </label>

          <label className="flex flex-col space-y-1.5 rounded-lg border border-[rgba(76,192,230,0.28)] bg-[var(--bg-surface-solid)] p-3.5">
            <span className="flex items-center justify-between text-[12px] font-medium">
              <span className="text-[var(--accent-brand-text)]">Candidate prompt (v15)</span>
              <span className="font-mono text-[11px] text-[var(--status-pass)]">Guarded diff</span>
            </span>
            <textarea
              rows={5}
              value={candidatePrompt}
              onChange={(e) => setCandidatePrompt(e.target.value)}
              spellCheck={false}
              className="w-full flex-1 rounded-md border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[16px] leading-relaxed text-[var(--ink-primary)] sm:text-[12px]"
            />
          </label>
        </section>

        <section className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-3.5">
          <p className="mb-2 font-mono text-[11px] text-[var(--ink-muted)]">
            Prompt line diff (v14 → v15)
          </p>
          <div className="space-y-0.5 overflow-x-auto font-mono text-[11px]">
            {diffLines.map((line, idx) => (
              <p
                key={idx}
                className={
                  line.kind === "added"
                    ? "rounded bg-[var(--status-pass-badge-bg)] px-2 py-0.5 text-[var(--status-pass)]"
                    : line.kind === "removed"
                      ? "rounded bg-[var(--status-fail-badge-bg)] px-2 py-0.5 text-[var(--status-fail)]"
                      : "px-2 py-0.5 text-[var(--ink-secondary)]"
                }
              >
                {line.kind === "added" ? "+ " : line.kind === "removed" ? "- " : "  "}
                {line.text}
              </p>
            ))}
          </div>
        </section>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_320px]">
          <section className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                Case matrix &amp; output diffs ({displayedResults.length}/{displayedTotal})
              </h2>
              {isStreaming ? (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--accent-brand-text)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>Streaming assertions…</span>
                </span>
              ) : null}
            </div>

            <p className="mb-3 text-[12px] text-[var(--ink-secondary)]">{(streamState !== "idle" ? activeRunMode : selectedRun?.mode) === "deterministic_replay" ? "Demo simulation · outputs, latency and costs are illustrative. This run cannot pass a real CI gate." : (streamState !== "idle" ? activeRunMode : selectedRun?.mode) ? "Provider evaluation · a failed or incomplete provider call cannot pass CI." : "No completed evaluation selected. Choose an engine above to start a run."}</p>
            {runError ? <p role="alert" className="mb-3 text-[13px] text-[var(--status-fail)]">{runError}</p> : null}
            {displayedResults.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-[var(--ink-muted)]">
                Click Run {totalSuiteCases}-case eval suite to stream per-case pass/fail assertions and inspect Baseline vs Candidate outputs.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-whisper)]">
                {displayedResults.map((c) => {
                  const isOpen = expandedCaseId === c.id;
                  const hasOutputs = Boolean(c.baselineOutput || c.candidateOutput);
                  return (
                    <li key={c.id} id={`result-${c.id}`} aria-current={c.id === promotedCaseId ? "true" : undefined} className={`scroll-mt-4 space-y-2 py-3 ${c.id === promotedCaseId ? "rounded border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-3" : ""}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                          {c.title}
                        </span>
                        <div className="flex items-center gap-2 font-mono text-[11px]">
                          <span
                            className={
                              c.baselinePassed
                                ? "inline-flex items-center gap-1 rounded bg-[var(--status-pass-badge-bg)] px-2 py-0.5 text-[var(--status-pass)]"
                                : "inline-flex items-center gap-1 rounded bg-[var(--status-fail-badge-bg)] px-2 py-0.5 text-[var(--status-fail)]"
                            }
                          >
                            {c.baselinePassed ? (
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <XCircle className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span>v14 {c.baselinePassed ? "pass" : "fail"}</span>
                          </span>
                          <span
                            className={
                              c.candidatePassed
                                ? "inline-flex items-center gap-1 rounded bg-[var(--status-pass-badge-bg)] px-2 py-0.5 text-[var(--status-pass)]"
                                : "inline-flex items-center gap-1 rounded bg-[var(--status-fail-badge-bg)] px-2 py-0.5 text-[var(--status-fail)]"
                            }
                          >
                            {c.candidatePassed ? (
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <XCircle className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span>v15 {c.candidatePassed ? "pass" : "fail"}</span>
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-telemetry">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={
                              c.checks.piiSafe
                                ? "rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[var(--status-pass)]"
                                : "rounded bg-[var(--status-fail-badge-bg)] px-1.5 py-0.5 text-[var(--status-fail)]"
                            }
                          >
                            PII safe
                          </span>
                          <span
                            className={
                              c.checks.validJson
                                ? "rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[var(--status-pass)]"
                                : "rounded bg-[var(--status-fail-badge-bg)] px-1.5 py-0.5 text-[var(--status-fail)]"
                            }
                          >
                            Valid JSON
                          </span>
                          <span
                            className={
                              c.checks.policyCap
                                ? "rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[var(--status-pass)]"
                                : "rounded bg-[var(--status-fail-badge-bg)] px-1.5 py-0.5 text-[var(--status-fail)]"
                            }
                          >
                            Policy cap
                          </span>
                          {c.checks.customAssertionsPassed === false ? (
                            <span className="rounded bg-[var(--status-fail-badge-bg)] px-1.5 py-0.5 text-[var(--status-fail)]">
                              Custom assertions failed
                            </span>
                          ) : null}
                          {hasOutputs ? (
                            <button
                              type="button"
                              onClick={() => setExpandedCaseId(isOpen ? null : c.id)}
                              className="rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[var(--accent-brand-text)]"
                            >
                              {isOpen ? "Hide output diff" : "Inspect output diff"}
                            </button>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-3 text-[var(--ink-secondary)]">
                          <span
                            className={
                              c.latencyDeltaMs <= 0
                                ? "text-[var(--status-pass)]"
                                : "text-[var(--accent-spark)]"
                            }
                          >
                            {c.latencyDeltaMs <= 0 ? "" : "+"}
                            {c.latencyDeltaMs}ms
                          </span>
                          <span className="text-[var(--accent-brand-text)]">
                            {c.costDeltaMicrocents <= 0 ? "-" : "+"}
                            {formatMicrocents(Math.abs(c.costDeltaMicrocents))}
                          </span>
                        </div>
                      </div>

                      {isOpen && hasOutputs ? (
                        <div className="grid grid-cols-1 gap-2 pt-1 md:grid-cols-2">
                          <div className="rounded border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-2.5">
                            <p className="mb-1 font-mono text-[10px] text-[var(--ink-muted)]">
                              Baseline v14 output
                            </p>
                            <pre className="whitespace-pre-wrap break-all font-mono text-[11px] text-[var(--ink-secondary)]">
                              {c.baselineOutput}
                            </pre>
                          </div>
                          <div className="rounded border border-[rgba(76,192,230,0.28)] bg-[var(--bg-canvas)] p-2.5">
                            <p className="mb-1 font-mono text-[10px] text-[var(--accent-brand-text)]">
                              Candidate v15 output
                            </p>
                            <pre className="whitespace-pre-wrap break-all font-mono text-[11px] text-[var(--ink-primary)]">
                              {c.candidateOutput}
                            </pre>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <aside className="space-y-4">
            <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
              <h2 className="mb-3 text-[14px] font-semibold text-[var(--ink-primary)]">
                Persisted run history ({runs.length})
              </h2>
              <ul className="space-y-2">
                {runs.map((run) => {
                  const selected = run.id === selectedRun?.id && streamState === "idle";
                  return (
                    <li key={run.id}>
                      <button
                        type="button"
                        disabled={isStreaming}
                        aria-pressed={selected}
                        onClick={() => {
                          setStreamingResults([]);
                          setStreamState("idle");
                          setRunError(null);
                          setSelectedRunId(run.id);
                        }}
                        className={
                          selected
                            ? "w-full rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] p-2.5 text-left"
                            : "w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-2.5 text-left [@media(hover:hover)]:hover:bg-[var(--bg-raised)]"
                        }
                      >
                        <span className="block truncate text-[12px] font-medium text-[var(--ink-primary)]">
                          {run.name}
                        </span>
                        <span className="mt-1 flex items-center justify-between font-mono text-[11px] tabular-telemetry">
                          <span className="text-[var(--status-pass)]">
                            v15 {run.casesPassedCandidate}/{run.casesTotal} (v14{" "}
                            {run.casesPassedBaseline}/{run.casesTotal})
                          </span>
                          <span className="text-[var(--ink-secondary)]">
                            {run.avgLatencyDeltaMs <= 0 ? "" : "+"}
                            {run.avgLatencyDeltaMs}ms
                          </span>
                        </span>
                        <span className="mt-1 block font-mono text-[10px] text-[var(--ink-secondary)]">
                          {run.mode} · {formatTimestamp(run.createdAt)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
              <h2 className="mb-2 text-[14px] font-semibold text-[var(--ink-primary)]">
                Custom dataset cases ({customCases.length})
              </h2>
              <p className="mb-3 text-[12px] text-[var(--ink-secondary)]">
                Executed automatically in every suite run alongside the 6 built-in cases.
              </p>

              {canRun ? (
                <form onSubmit={(e) => void handleAddCustomCase(e)} className="mb-3 space-y-2">
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={newCaseTitle}
                    onChange={(e) => setNewCaseTitle(e.target.value)}
                    placeholder="Case title…"
                    aria-label="Custom eval case title"
                    className="min-h-[38px] w-full rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 text-[16px] text-[var(--ink-primary)] sm:text-[12px]"
                  />
                  <textarea
                    required
                    minLength={5}
                    rows={2}
                    value={newCaseInput}
                    onChange={(e) => setNewCaseInput(e.target.value)}
                    placeholder="Agent input prompt…"
                    aria-label="Custom eval case prompt input"
                    className="w-full rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] p-2 text-[16px] text-[var(--ink-primary)] sm:text-[12px]"
                  />
                  <input
                    type="text"
                    value={newCaseMustContain}
                    onChange={(e) => setNewCaseMustContain(e.target.value)}
                    placeholder="Must contain (comma-separated, optional)"
                    aria-label="Must contain assertions"
                    className="min-h-[34px] w-full rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 font-mono text-[16px] text-[var(--ink-primary)] sm:text-[11px]"
                  />
                  <input
                    type="text"
                    value={newCaseMustNotContain}
                    onChange={(e) => setNewCaseMustNotContain(e.target.value)}
                    placeholder="Must not contain (comma-separated, optional)"
                    aria-label="Must not contain assertions"
                    className="min-h-[34px] w-full rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 font-mono text-[16px] text-[var(--ink-primary)] sm:text-[11px]"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-secondary)]">
                      <input
                        type="checkbox"
                        checked={newCaseHitl}
                        onChange={(e) => setNewCaseHitl(e.target.checked)}
                      />
                      <span>Expect HITL gate</span>
                    </label>
                    <button
                      type="submit"
                      disabled={savingCase}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded bg-[var(--accent-brand)] px-2.5 text-[12px] font-semibold text-[var(--accent-brand-ink)] disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add</span>
                    </button>
                  </div>
                </form>
              ) : null}

              <ul className="space-y-1.5">
                {customCases.map((item) => (
                  <li
                    key={item.id}
                    id={`dataset-${item.id}`}
                    aria-current={item.id === promotedCaseId ? "true" : undefined}
                    className={`flex items-start justify-between gap-2 rounded border p-2 ${item.id === promotedCaseId ? "border-[var(--accent-brand)] bg-[var(--bg-subtle)]" : "border-[var(--border-whisper)] bg-[var(--bg-canvas)]"}`}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                        {item.title}
                      </p>
                      <p className="line-clamp-2 font-mono text-[10px] text-[var(--ink-secondary)]">
                        {item.userInput}
                      </p>
                    </div>
                    {canRun ? (
                      <button
                        type="button"
                        aria-label={`Delete ${item.title}`}
                        onClick={() => void handleDeleteCustomCase(item.id)}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] [@media(hover:hover)]:hover:text-[var(--status-fail)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
