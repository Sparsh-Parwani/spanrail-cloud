"use client";

import { useId, useMemo, useState } from "react";
import { cn } from "@/lib/utils";

export type StepKind = "llm" | "tool" | "retrieval" | "guardrail" | "hitl" | "other";
export type StepStatus = "ok" | "error" | "running" | "pending_approval" | "blocked" | "cached";

export interface WaterfallStep {
  id: string;
  name: string;
  kind: StepKind;
  status: StepStatus;
  /** Milliseconds from the start of the run. */
  startMs: number;
  durationMs: number;
  args?: Record<string, unknown>;
  result?: unknown;
  error?: string;
  children?: WaterfallStep[];
}

export interface ToolWaterfallProps {
  steps: WaterfallStep[];
  /** Run length for the bar scale. Defaults to the latest step end. */
  totalMs?: number;
  /** Ids expanded on first render. */
  defaultExpandedIds?: string[];
  /** Highlighted step in select mode. */
  selectedId?: string | null;
  label?: string;
  className?: string;
  /**
   * Select mode: pass this to use the rows as a master list for a details panel you render
   * yourself. Rows become toggle buttons, nested steps are always shown and nothing expands inline.
   */
  onSelect?: (id: string) => void;
}

const KIND: Record<StepKind, { label: string; bar: string }> = {
  llm: { label: "LLM", bar: "bg-brand" },
  tool: { label: "Tool", bar: "bg-edited" },
  retrieval: { label: "Retrieval", bar: "bg-pass" },
  guardrail: { label: "Guardrail", bar: "bg-pass" },
  hitl: { label: "Approval", bar: "bg-spark" },
  other: { label: "Other", bar: "bg-ink-secondary" },
};
const STATUS: Record<StepStatus, { label: string; text: string }> = {
  ok: { label: "OK", text: "text-pass" },
  error: { label: "Error", text: "text-fail" },
  running: { label: "Running", text: "text-brand-text" },
  pending_approval: { label: "Awaiting approval", text: "text-spark" },
  blocked: { label: "Blocked", text: "text-fail" },
  cached: { label: "Cached", text: "text-ink-secondary" },
};

interface Ctx {
  total: number;
  open: Set<string>;
  toggle: (id: string) => void;
  selectedId: string | null;
  onSelect?: (id: string) => void;
}

export function formatMs(ms: number): string {
  const v = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  return v < 1000 ? `${Math.round(v)}ms` : `${(v / 1000).toFixed(2)}s`;
}

function endOf(steps: WaterfallStep[]): number {
  return steps.reduce((m, s) => Math.max(m, s.startMs + s.durationMs, endOf(s.children ?? [])), 0);
}

const hasDetail = (s: WaterfallStep) =>
  s.args !== undefined || s.result !== undefined || s.error !== undefined || (s.children?.length ?? 0) > 0;

export function ToolWaterfall({ steps, totalMs, defaultExpandedIds = [], selectedId = null, label = "Tool execution waterfall", className, onSelect }: ToolWaterfallProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(defaultExpandedIds));
  const total = Math.max(1, totalMs ?? endOf(steps));
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <section aria-label={label} className={cn("rounded-lg border border-line bg-surface text-ink-primary", className)}>
      <div className="flex justify-between border-b border-line px-3 py-1.5 font-mono text-[11px] tabular-nums text-ink-secondary">
        <span>0ms</span>
        <span>{formatMs(total)}</span>
      </div>
      {steps.length === 0 ? (
        <p className="p-4 text-[13px] text-ink-secondary">No steps recorded for this run.</p>
      ) : (
        <StepList steps={steps} ctx={{ total, open, toggle, selectedId, onSelect }} level={1} />
      )}
    </section>
  );
}

function StepList({ steps, ctx, level }: { steps: WaterfallStep[]; ctx: Ctx; level: number }) {
  return (
    <ul className={cn(level > 1 && "ml-4 border-l border-line")}>
      {steps.map((s) => (
        <StepRow key={s.id} step={s} ctx={ctx} level={level} />
      ))}
    </ul>
  );
}

function StepRow({ step, ctx, level }: { step: WaterfallStep; ctx: Ctx; level: number }) {
  const { total, open, toggle, selectedId, onSelect } = ctx;
  const uid = useId();
  const selectMode = onSelect !== undefined;
  const expandable = !selectMode && hasDetail(step);
  const expanded = expandable && open.has(step.id);
  const kind = KIND[step.kind];
  const status = STATUS[step.status];
  const left = Math.min(100, Math.max(0, (step.startMs / total) * 100));
  const width = Math.min(100 - left, Math.max(0.5, (Math.max(0, step.durationMs) / total) * 100));
  const content = useMemo(
    () => (
      <>
        <span className="truncate font-mono text-[13px]">{step.name}</span>
        <span className="shrink-0 rounded bg-subtle px-1.5 py-0.5 text-[11px] text-ink-secondary">{kind.label}</span>
        <span className={cn("shrink-0 text-[11px] font-medium", status.text)}>{status.label}</span>
        <span className="ml-auto shrink-0 font-mono text-[12px] tabular-nums text-ink-secondary">{formatMs(step.durationMs)}</span>
      </>
    ),
    [step.name, step.durationMs, kind.label, status.label, status.text],
  );

  return (
    <li>
      <div className="px-3 py-1.5">
        {selectMode ? (
          <button
            type="button"
            aria-pressed={selectedId === step.id}
            onClick={() => onSelect(step.id)}
            className={cn("flex min-h-11 w-full items-center gap-2 rounded-md px-1 text-left", selectedId === step.id && "bg-raised")}
          >
            <span aria-hidden="true" className="w-3 shrink-0" />
            {content}
          </button>
        ) : expandable ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={`${uid}-detail`}
            onClick={() => toggle(step.id)}
            className="flex min-h-11 w-full items-center gap-2 text-left"
          >
            <span aria-hidden="true" className="w-3 shrink-0 font-mono text-[11px] text-ink-secondary">
              {expanded ? "\u25be" : "\u25b8"}
            </span>
            {content}
          </button>
        ) : (
          <div className="flex min-h-11 w-full items-center gap-2">
            <span aria-hidden="true" className="w-3 shrink-0" />
            {content}
          </div>
        )}
        <div className="relative mt-0.5 h-2 w-full rounded-full bg-subtle" role="img" aria-label={`${step.name} started at ${formatMs(step.startMs)}, lasted ${formatMs(step.durationMs)}`}>
          <div className={cn("absolute inset-y-0 rounded-full", kind.bar, step.status === "error" && "bg-fail")} style={{ left: `${left}%`, width: `${width}%` }} />
        </div>
      </div>

      {selectMode && step.children?.length ? (
        <StepList steps={step.children} ctx={ctx} level={level + 1} />
      ) : null}

      {expanded ? (
        <div id={`${uid}-detail`} className="space-y-2 px-3 pb-2 pl-8">
          {step.error ? (
            <p role="alert" className="rounded bg-fail-badge p-2 font-mono text-[12px] text-fail">
              {step.error}
            </p>
          ) : null}
          {step.args !== undefined ? <Json label="Arguments" value={step.args} /> : null}
          {step.result !== undefined ? <Json label="Result" value={step.result} /> : null}
          {step.children?.length ? <StepList steps={step.children} ctx={ctx} level={level + 1} /> : null}
        </div>
      ) : null}
    </li>
  );
}

function Json({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <p className="text-[11px] font-medium text-ink-secondary">{label}</p>
      <pre tabIndex={0} aria-label={label} className="mt-0.5 max-h-48 overflow-auto rounded bg-canvas p-2 font-mono text-[12px] text-ink-primary">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}
