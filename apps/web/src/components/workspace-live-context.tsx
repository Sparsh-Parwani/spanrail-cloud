"use client";

import { invokeAction } from "@/lib/action-transport";
import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { updateGuardrailPolicyAction } from "@/app/actions";
import type { HitlCheckpointDto } from "@/dal/hitl";
import type { WorkspaceShellData } from "@/dal/shell";
import type { GuardrailPolicyConfig } from "@/lib/guardrails";

export type AgentScenario = "refund_1420" | "sql_write_prod" | "wire_payout_escalation";

interface WorkspaceLiveContextValue {
  shell: WorkspaceShellData;
  checkpoints: HitlCheckpointDto[];
  pendingCount: number;
  sseStatus: "connecting" | "live" | "reconnecting" | "paused";
  policy: GuardrailPolicyConfig;
  setCheckpoints: React.Dispatch<React.SetStateAction<HitlCheckpointDto[]>>;
  isRunningAgent: boolean;
  runDemoAgent: (scenario?: AgentScenario) => Promise<{ traceId?: string; checkpointId?: string | null }>;
  togglePolicyField: (
    field: "semanticCacheEnabled" | "piiRedactionEnabled" | "loopBreakerEnabled" | "simFailureMode",
    nextValue: boolean
  ) => Promise<void>;
  updatePolicyLocal: (next: GuardrailPolicyConfig) => void;
  reconcile: () => Promise<boolean>;
  commandOpen: boolean;
  setCommandOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

const WorkspaceLiveContext = createContext<WorkspaceLiveContextValue | null>(null);

function upsertCheckpointList(
  prev: HitlCheckpointDto[],
  incoming: HitlCheckpointDto
): HitlCheckpointDto[] {
  const map = new Map(prev.map((item) => [item.id, item]));
  map.set(incoming.id, incoming);
  return Array.from(map.values()).sort((a, b) => {
    const aPend = a.state === "PENDING_APPROVAL" ? 0 : 1;
    const bPend = b.state === "PENDING_APPROVAL" ? 0 : 1;
    if (aPend !== bPend) return aPend - bPend;
    return b.seq - a.seq;
  });
}

export function WorkspaceLiveProvider({
  initialShell,
  children,
}: {
  initialShell: WorkspaceShellData;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [checkpoints, setCheckpoints] = useState<HitlCheckpointDto[]>(
    initialShell.initialCheckpoints
  );
  const [policy, setPolicy] = useState<GuardrailPolicyConfig>(initialShell.policy);
  const [sseStatus, setSseStatus] = useState<"connecting" | "live" | "reconnecting" | "paused">(
    "connecting"
  );
  const [isRunningAgent, setIsRunningAgent] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

  const reconcile = useCallback(async () => {
    try {
      const response = await fetch("/api/workspace", { cache: "no-store" });
      if (!response.ok) throw new Error("Workspace refresh failed");
      const saved = await response.json() as WorkspaceShellData;
      setPolicy(saved.policy);
      setCheckpoints(saved.initialCheckpoints);
      return true;
    } catch {
      toast.error("Saved state could not be refreshed. Reload before another write.");
      return false;
    }
  }, []);

  useEffect(() => {
    const recover = () => { void (async () => {
      await reconcile();
      await queryClient.invalidateQueries();
      router.refresh();
    })(); };
    window.addEventListener("spanrail:unknown-write", recover);
    return () => window.removeEventListener("spanrail:unknown-write", recover);
  }, [reconcile, queryClient, router]);

  const policyWrite = useRef(false);
  const policyRef = useRef(policy);
  useEffect(() => {
    policyRef.current = policy;
  }, [policy]);

  // Visibility-aware SSE: closes when tab is hidden and only opens live stream on / and /hitl
  const shouldStream = pathname === "/" || pathname.startsWith("/hitl");

  useEffect(() => {
    if (!shouldStream) {
      return;
    }

    let closed = false;
    let es: EventSource | null = null;

    const connect = () => {
      if (closed || document.visibilityState === "hidden") return;
      es?.close();
      setSseStatus("connecting");
      es = new EventSource("/api/hitl/stream");

      es.onopen = () => {
        if (!closed) setSseStatus("live");
      };

      es.addEventListener("snapshot", (event) => {
        if (closed) return;
        try {
          const parsed = JSON.parse((event as MessageEvent).data) as {
            checkpoints?: HitlCheckpointDto[];
          };
          if (Array.isArray(parsed.checkpoints)) {
            setCheckpoints(parsed.checkpoints);
            setSseStatus("live");
          }
        } catch {
          // Ignore malformed frame
        }
      });

      es.addEventListener("checkpoint_upsert", (event) => {
        if (closed) return;
        try {
          const incoming = JSON.parse((event as MessageEvent).data) as HitlCheckpointDto;
          if (incoming?.id) {
            setCheckpoints((prev) => upsertCheckpointList(prev, incoming));
            setSseStatus("live");
          }
        } catch {
          // Ignore malformed frame
        }
      });

      es.onerror = () => {
        if (!closed) setSseStatus("reconnecting");
      };
    };

    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        es?.close();
        es = null;
        if (!closed) setSseStatus("paused");
      } else {
        connect();
      }
    };

    connect();
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      es?.close();
    };
  }, [shouldStream]);

  const runDemoAgent = useCallback(
    async (scenario: AgentScenario = "refund_1420") => {
      if (isRunningAgent) return {};
      setIsRunningAgent(true);
      try {
        const res = await fetch("/api/agent/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scenario, mode: "deterministic" }),
        });

        const data = (await res.json()) as {
          traceId?: string;
          externalTraceId?: string;
          checkpointId?: string | null;
          pausedForApproval?: boolean;
          cacheHit?: boolean;
          modeUsed?: string;
          fallbackReason?: string;
          error?: string;
        };

        if (!res.ok) {
          toast.error(data.error || "Unable to run HITL demo agent.", {
            description: `HTTP ${res.status}`,
          });
          return {};
        }

        await queryClient.invalidateQueries({ queryKey: ["traces"] });

        const modeLabel =
          data.cacheHit
            ? "Exact prompt cache hit ($0 LLM)"
            : data.modeUsed === "live_gemini"
              ? "Live Gemini"
              : data.modeUsed?.startsWith("byok_")
                ? "BYOK LLM"
                : "Deterministic replay";

        toast.success(
          data.pausedForApproval
            ? "HITL checkpoint paused for operator review"
            : "Agent trace completed under policy",
          {
            description: `${data.externalTraceId ?? "Trace"} · ${modeLabel}`,
          }
        );

        await reconcile();
        if (data.checkpointId) router.push(`/hitl?checkpoint=${data.checkpointId}`);
        return { traceId: data.traceId, checkpointId: data.checkpointId ?? null };
      } catch {
        toast.error("Network error while dispatching demo agent.");
        return {};
      } finally {
        setIsRunningAgent(false);
      }
    },
    [isRunningAgent, queryClient, reconcile, router]
  );

  const togglePolicyField = useCallback(
    async (
      field:
        | "semanticCacheEnabled"
        | "piiRedactionEnabled"
        | "loopBreakerEnabled"
        | "simFailureMode",
      nextValue: boolean
    ) => {
      async function runAttempt(): Promise<void> {
        const previous = policyRef.current;
        const optimistic: GuardrailPolicyConfig = { ...previous, [field]: nextValue };
        if (policyWrite.current) return;
        policyWrite.current = true;
        setPolicy(optimistic);

        const res = await invokeAction(() => updateGuardrailPolicyAction({ [field]: nextValue }));
        policyWrite.current = false;
        if (!res.ok) {
          if (res.code === "TRANSPORT_UNKNOWN") {
            toast.error(res.error);
            await reconcile();
            return;
          }
          setPolicy(previous);
          toast.error("Policy change rolled back", {
            description: res.error,
            action: {
              label: "Retry",
              onClick: () => {
                void runAttempt();
              },
            },
          });
          return;
        }

        setPolicy(res.data);
        if (field === "simFailureMode") {
          toast(
            nextValue ? "Simulated server failure enabled" : "Simulated server failure disabled",
            {
              description: nextValue
                ? "Mutations will now return 503 after 220ms to test optimistic rollback."
                : "Normal Neon Postgres persistence restored.",
            }
          );
        }
      }

      await runAttempt();
    },
    [reconcile]
  );

  // Global keyboard shortcuts: Cmd/Ctrl+K (Command Palette), Alt+N (New HITL agent run via event.code)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === "KeyN") {
        event.preventDefault();
        void runDemoAgent("refund_1420");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [runDemoAgent]);

  const pendingCount = useMemo(
    () => checkpoints.filter((c) => c.state === "PENDING_APPROVAL").length,
    [checkpoints]
  );

  const effectiveSseStatus = shouldStream ? sseStatus : "paused";

  const value = useMemo<WorkspaceLiveContextValue>(
    () => ({
      shell: initialShell,
      reconcile,
      checkpoints,
      pendingCount,
      sseStatus: effectiveSseStatus,
      policy,
      setCheckpoints,
      isRunningAgent,
      runDemoAgent,
      togglePolicyField,
      updatePolicyLocal: setPolicy,
      commandOpen,
      setCommandOpen,
    }),
    [
      initialShell,
      reconcile,
      checkpoints,
      pendingCount,
      effectiveSseStatus,
      policy,
      isRunningAgent,
      runDemoAgent,
      togglePolicyField,
      commandOpen,
    ]
  );

  return (
    <WorkspaceLiveContext.Provider value={value}>
      {children}
    </WorkspaceLiveContext.Provider>
  );
}

export function useWorkspaceLive(): WorkspaceLiveContextValue {
  const ctx = useContext(WorkspaceLiveContext);
  if (!ctx) {
    throw new Error("useWorkspaceLive must be used inside WorkspaceLiveProvider.");
  }
  return ctx;
}