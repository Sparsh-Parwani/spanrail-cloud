"use client";

import { invokeAction } from "@/lib/action-transport";
import { useQueryClient } from "@tanstack/react-query";
import { Switch } from "@base-ui/react/switch";
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  LogOut,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import {
  createOrgApiKeyAction,
  revokeOrgApiKeyAction,
  rotateWebhookSigningSecretAction,
  updateGuardrailPolicyAction,
  updateOrgMemberRoleAction,
} from "@/app/actions";
import { useWorkspaceLive } from "@/components/workspace-live-context";
import { authClient } from "@/lib/auth-client";
import { formatCents, formatConfidence, formatTimestamp } from "@/lib/format";

export interface SettingsInitialData {
  webhookSigningSecret: string | null;
  members: Array<{
    memberId: string;
    userId: string;
    name: string;
    email: string;
    role: string;
    createdAt: string;
  }>;
  apiKeys: Array<{
    id: string;
    name: string;
    maskedKey: string;
    enabled: boolean;
    requestCount: number;
    lastRequest: string | null;
    expiresAt: string | null;
    createdAt: string;
  }>;
}

export function SettingsWorkbench({ initialData }: { initialData: SettingsInitialData }) {
  const queryClient = useQueryClient();
  const { shell, policy, togglePolicyField, updatePolicyLocal } = useWorkspaceLive();

  const isOrg = shell.workspace.kind === "org";
  const isAdmin =
    shell.workspace.kind === "org" &&
    (shell.workspace.role === "owner" || shell.workspace.role === "admin");
  const canEditPolicy = shell.workspace.kind === "sandbox" || isAdmin;

  const [spendCentsDraft, setSpendCentsDraft] = useState(policy.hitlSpendThresholdCents);
  const [minConfDraft, setMinConfDraft] = useState(policy.hitlMinConfidenceBps);
  const [savingThresholds, setSavingThresholds] = useState(false);

  const [webhookSecret, setWebhookSecret] = useState<string | null>(
    initialData.webhookSigningSecret
  );
  const [copiedWebhookSecret, setCopiedWebhookSecret] = useState(false);
  const [rotatingWebhookSecret, setRotatingWebhookSecret] = useState(false);

  const [apiKeys, setApiKeys] = useState(initialData.apiKeys);
  const [members, setMembers] = useState(initialData.members);
  const [savedData, setSavedData] = useState(initialData);
  if (savedData !== initialData) {
    setSavedData(initialData);
    setApiKeys(initialData.apiKeys);
    setMembers(initialData.members);
    setWebhookSecret(initialData.webhookSigningSecret);
  }
  const [keyName, setKeyName] = useState("");
  const [creatingKey, setCreatingKey] = useState(false);
  const [revealedKey, setRevealedKey] = useState<{ name: string; rawKey: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const handleSaveThresholds = async () => {
    if (!canEditPolicy || savingThresholds) return;
    setSavingThresholds(true);
    const previous = policy;
    updatePolicyLocal({
      ...policy,
      hitlSpendThresholdCents: spendCentsDraft,
      hitlMinConfidenceBps: minConfDraft,
    });

    const res = await invokeAction(() => updateGuardrailPolicyAction({
      hitlSpendThresholdCents: spendCentsDraft,
      hitlMinConfidenceBps: minConfDraft,
    }));
    setSavingThresholds(false);

    if (!res.ok) {
      updatePolicyLocal(previous);
      setSpendCentsDraft(previous.hitlSpendThresholdCents);
      setMinConfDraft(previous.hitlMinConfidenceBps);
      toast.error("Threshold update rolled back", { description: res.error });
      return;
    }

    updatePolicyLocal(res.data);
    toast.success("HITL policy thresholds saved");
  };

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || creatingKey) return;
    setCreatingKey(true);
    const res = await invokeAction(() => createOrgApiKeyAction({
      name: keyName.trim() || "Production agent SDK",
      expiresInDays: 90,
    }));
    setCreatingKey(false);

    if (!res.ok) {
      toast.error("Unable to create API key", { description: res.error });
      return;
    }

    setRevealedKey({ name: res.data.name, rawKey: res.data.rawKey });
    setKeyName("");
    setApiKeys((prev) => [
      {
        id: res.data.id,
        name: res.data.name,
        maskedKey: res.data.maskedKey,
        enabled: true,
        requestCount: 0,
        lastRequest: null,
        expiresAt: null,
        createdAt: new Date().toISOString(),
      },
      ...prev,
    ]);
    toast.success("API key created — copy it now (shown once)");
  };

  const handleRevokeKey = async (keyId: string) => {
    if (!isAdmin) return;
    const prevKeys = apiKeys;
    setApiKeys((curr) => curr.filter((k) => k.id !== keyId));

    const res = await invokeAction(() => revokeOrgApiKeyAction({ keyId }));
    if (!res.ok) {
      setApiKeys(prevKeys);
      toast.error("Failed to revoke API key", { description: res.error });
      return;
    }
    toast.success("API key revoked");
  };

  const handleRoleChange = async (
    memberId: string,
    role: "admin" | "approver" | "viewer"
  ) => {
    if (!isAdmin) return;
    const prevMembers = members;
    setMembers((curr) =>
      curr.map((m) => (m.memberId === memberId ? { ...m, role } : m))
    );

    const res = await invokeAction(() => updateOrgMemberRoleAction({ memberId, role }));
    if (!res.ok) {
      setMembers(prevMembers);
      toast.error("Role update rejected", { description: res.error });
      return;
    }
    toast.success(`Member role updated to ${role}`);
  };

  const handleCopyRevealedKey = async () => {
    if (!revealedKey) return;
    try {
      await navigator.clipboard.writeText(revealedKey.rawKey);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleSignOut = async () => {
    const result = await authClient.signOut();
    if (result.error) { toast.error("Sign out failed. Try again."); return; }
    await queryClient.cancelQueries();
    queryClient.clear();
    // Cross the auth boundary with a fresh document, discarding cached RSC shells.
    window.location.replace("/api/sandbox/bootstrap?next=%2F");
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] p-3 md:p-5">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-whisper)] pb-3">
          <div>
            <h1 className="text-[clamp(1.25rem,1.5vw,1.5rem)] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              Settings &amp; guardrails
            </h1>
            <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">
              Live tenant policies wired directly into ingestion and the HITL gate, plus webhook signing secrets, org API keys, and RBAC roles.
            </p>
          </div>
          {isOrg ? (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-3.5 text-[13px] font-medium text-[var(--ink-primary)] [@media(pointer:fine)]:min-h-9"
            >
              <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Sign out</span>
            </button>
          ) : null}
        </div>

        {/* Guardrail Policies */}
        <section className="space-y-4 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
              Inline guardrail policies
            </h2>
            {!canEditPolicy ? (
              <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                Admin role required to edit
              </span>
            ) : null}
          </div>

          <div className="divide-y divide-[var(--border-whisper)]">
            {(
              [
                {
                  key: "piiRedactionEnabled",
                  title: "Inline PII redaction",
                  desc: "Automatically masks Luhn-verified card PANs, emails, SSNs, and cloud/JWT/PEM secrets in ingested spans.",
                  checked: policy.piiRedactionEnabled,
                },
                {
                  key: "loopBreakerEnabled",
                  title: "Infinite tool-loop breaker",
                  desc: "Blocks traces with >= 3 consecutive identical tool calls, > 4 same-tool calls (argument-drift), or A-B-A-B ping-pong cycles across LLM steps.",
                  checked: policy.loopBreakerEnabled,
                },
                {
                  key: "semanticCacheEnabled",
                  title: "Exact prompt cache gate",
                  desc: "Short-circuits repeated LLM planning calls via tenant-scoped semantic_cache_entries while preserving HITL spend/confidence gates.",
                  checked: policy.semanticCacheEnabled,
                },
              ] as const
            ).map((item) => (
              <div key={item.key} className="flex items-center justify-between gap-4 py-3">
                <div>
                  <p className="text-[13px] font-medium text-[var(--ink-primary)]">
                    {item.title}
                  </p>
                  <p className="text-[12px] text-[var(--ink-secondary)]">{item.desc}</p>
                </div>
                <Switch.Root
                  aria-label={item.title}
                  checked={item.checked}
                  disabled={!canEditPolicy}
                  onCheckedChange={(v) => void togglePolicyField(item.key, v)}
                  className="relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hover)] bg-[var(--bg-subtle)] transition-colors data-[checked]:border-[var(--accent-brand)] data-[checked]:bg-[var(--accent-brand)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Switch.Thumb className="block h-4 w-4 translate-x-1 rounded-full bg-[var(--ink-primary)] transition-transform data-[checked]:translate-x-5 data-[checked]:bg-[var(--accent-brand-ink)]" />
                </Switch.Root>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-4 border-t border-[var(--border-whisper)] pt-4 md:grid-cols-2">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span id="spend-threshold-label" className="text-[12px] font-medium text-[var(--ink-primary)]">
                  HITL spend threshold
                </span>
                <span className="tabular-telemetry font-mono text-[13px] font-semibold text-[var(--accent-spark)]">
                  {formatCents(spendCentsDraft)}
                </span>
              </div>
              <input
                type="range"
                aria-labelledby="spend-threshold-label"
                min={0}
                max={500_000}
                step={5_000}
                disabled={!canEditPolicy}
                value={spendCentsDraft}
                onChange={(e) => setSpendCentsDraft(Number(e.target.value))}
                className="w-full accent-[var(--accent-brand)]"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span id="confidence-threshold-label" className="text-[12px] font-medium text-[var(--ink-primary)]">
                  HITL minimum confidence
                </span>
                <span className="tabular-telemetry font-mono text-[13px] font-semibold text-[var(--accent-brand-text)]">
                  {formatConfidence(minConfDraft)}
                </span>
              </div>
              <input
                type="range"
                aria-labelledby="confidence-threshold-label"
                min={5000}
                max={9900}
                step={100}
                disabled={!canEditPolicy}
                value={minConfDraft}
                onChange={(e) => setMinConfDraft(Number(e.target.value))}
                className="w-full accent-[var(--accent-brand)]"
              />
            </div>
          </div>

          {canEditPolicy ? (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={savingThresholds}
                onClick={() => void handleSaveThresholds()}
                className="min-h-[44px] rounded-md bg-[var(--accent-brand)] px-4 text-[13px] font-semibold text-[var(--accent-brand-ink)] disabled:opacity-50 [@media(hover:hover)]:hover:bg-[var(--accent-brand-hover)] [@media(pointer:fine)]:min-h-9"
              >
                {savingThresholds ? "Saving…" : "Save HITL thresholds"}
              </button>
            </div>
          ) : null}
        </section>

        {/* Simulated Server Failure Mode (QA Optimistic Rollback Toggle) */}
        <section className="rounded-lg border border-[rgba(248,113,113,0.3)] bg-[var(--bg-surface-solid)] p-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--status-fail)]" aria-hidden="true" />
                <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                  Simulated server failure mode (QA rollback test)
                </h2>
              </div>
              <p className="text-[12px] text-[var(--ink-secondary)]">
                When enabled, Star/Review mutations, HITL approvals, and policy updates fail with HTTP 503 after 220ms to prove instant 0ms optimistic rollback and error recovery.
              </p>
            </div>
            <Switch.Root
              aria-label="Simulated server failure mode"
              checked={policy.simFailureMode}
              disabled={!canEditPolicy}
              onCheckedChange={(v) => void togglePolicyField("simFailureMode", v)}
              className="relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hover)] bg-[var(--bg-subtle)] transition-colors data-[checked]:border-[var(--status-fail)] data-[checked]:bg-[var(--status-fail)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Switch.Thumb className="block h-4 w-4 translate-x-1 rounded-full bg-[var(--ink-primary)] transition-transform data-[checked]:translate-x-5 data-[checked]:bg-[var(--accent-brand-ink)]" />
            </Switch.Root>
          </div>
        </section>

        {/* Outbound HITL Webhook Signing Secret (whsec_* — hidden for viewer & approver) */}
        <section className="space-y-3 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                Outbound HITL webhook signing secret (X-Spanrail-Signature)
              </h2>
              <p className="text-[12px] text-[var(--ink-secondary)]">
                Verify callbacks with{" "}
                <code className="font-mono text-[11px] text-[var(--ink-primary)]">
                  {"verifyHitlWebhookSignature({ rawBody, signatureHeader, secret })"}
                </code>{" "}
                from <code className="font-mono text-[11px] text-[var(--ink-primary)]">@spanrail/sdk</code>.
              </p>
            </div>
            {canEditPolicy && webhookSecret ? (
              <button
                type="button"
                disabled={rotatingWebhookSecret}
                onClick={async () => {
                  setRotatingWebhookSecret(true);
                  const res = await invokeAction(() => rotateWebhookSigningSecretAction());
                  setRotatingWebhookSecret(false);
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  setWebhookSecret(res.data.webhookSigningSecret);
                  toast.success("Rotated outbound webhook signing secret");
                }}
                className="inline-flex min-h-[36px] items-center rounded border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--ink-primary)] disabled:opacity-50"
              >
                {rotatingWebhookSecret ? "Rotating…" : "Rotate secret"}
              </button>
            ) : null}
          </div>
          {webhookSecret ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border-whisper)] bg-[var(--bg-canvas)] px-3 py-2">
              <code className="break-all font-mono text-[12px] text-[var(--accent-brand-text)]">
                {webhookSecret}
              </code>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(webhookSecret);
                    setCopiedWebhookSecret(true);
                    setTimeout(() => setCopiedWebhookSecret(false), 1600);
                  } catch {
                    // Ignore
                  }
                }}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded bg-[var(--bg-subtle)] px-2.5 text-[11px] font-medium text-[var(--ink-primary)]"
              >
                {copiedWebhookSecret ? (
                  <Check className="h-3.5 w-3.5 text-[var(--status-pass)]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedWebhookSecret ? "Copied" : "Copy secret"}</span>
              </button>
            </div>
          ) : (
            <p className="rounded border border-[var(--border-whisper)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[12px] text-[var(--ink-muted)]">
              Owner or admin role required to view or rotate the webhook signing secret.
            </p>
          )}
        </section>

        {/* Organization API Keys (@better-auth/api-key sr_live_*) */}
        <section className="space-y-4 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 shrink-0 text-[var(--accent-brand-text)]" aria-hidden="true" />
            <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
              Organization API keys (`sr_live_*`)
            </h2>
          </div>

          {!isOrg ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)] p-4">
              <p className="text-[13px] text-[var(--ink-secondary)]">
                Sign in to create persistent organizations and provision hashed `sr_live_*` ingestion keys for `@spanrail/sdk`.
              </p>
              <Link
                href="/sign-in"
                className="inline-flex min-h-[44px] items-center rounded-md bg-[var(--accent-brand)] px-4 text-[13px] font-semibold text-[var(--accent-brand-ink)] [@media(pointer:fine)]:min-h-9"
              >
                Sign in / create org
              </Link>
            </div>
          ) : (
            <>
              {isAdmin ? (
                <form onSubmit={(e) => void handleCreateApiKey(e)} className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={keyName}
                    onChange={(e) => setKeyName(e.target.value)}
                    placeholder="Key name (e.g. prod-refund-agent)"
                    aria-label="New API key name"
                    required
                    minLength={2}
                    maxLength={64}
                    className="min-h-[44px] flex-1 rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[16px] text-[var(--ink-primary)] sm:text-[13px] [@media(pointer:fine)]:min-h-9"
                  />
                  <button
                    type="submit"
                    disabled={creatingKey}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-md bg-[var(--accent-brand)] px-4 text-[13px] font-semibold text-[var(--accent-brand-ink)] disabled:opacity-50 [@media(pointer:fine)]:min-h-9"
                  >
                    <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{creatingKey ? "Creating…" : "Create API key"}</span>
                  </button>
                </form>
              ) : (
                <p className="text-[12px] text-[var(--ink-muted)]">
                  Only org owners and admins can provision or revoke `sr_live_*` keys.
                </p>
              )}

              {revealedKey ? (
                <div
                  role="status"
                  className="space-y-2 rounded-lg border border-[rgba(52,211,153,0.4)] bg-[var(--status-pass-badge-bg)] p-3.5"
                >
                  <p className="text-[12px] font-semibold text-[var(--status-pass)]">
                    Copy your new key ({revealedKey.name}) — it will not be shown again
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-[var(--bg-canvas)] px-3 py-2">
                    <code className="break-all font-mono text-[12px] text-[var(--ink-primary)]">
                      {revealedKey.rawKey}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyRevealedKey()}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded bg-[var(--bg-subtle)] px-2.5 text-[11px] font-medium text-[var(--ink-primary)]"
                    >
                      {copiedKey ? (
                        <Check className="h-3.5 w-3.5 text-[var(--status-pass)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedKey ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                </div>
              ) : null}

              <ul className="divide-y divide-[var(--border-whisper)] rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)]">
                {apiKeys.length === 0 ? (
                  <li className="px-3.5 py-5 text-center text-[13px] text-[var(--ink-muted)]">
                    No organization API keys provisioned yet.
                  </li>
                ) : (
                  apiKeys.map((k) => (
                    <li
                      key={k.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="text-[13px] font-medium text-[var(--ink-primary)]">
                          {k.name}
                        </p>
                        <p className="font-mono text-[11px] text-[var(--ink-secondary)]">
                          {k.maskedKey} · {k.requestCount} requests · created{" "}
                          {formatTimestamp(k.createdAt)}
                        </p>
                      </div>
                      {isAdmin ? (
                        <button
                          type="button"
                          onClick={() => void handleRevokeKey(k.id)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded border border-[rgba(248,113,113,0.35)] bg-[var(--status-fail-badge-bg)] px-2.5 text-[12px] text-[var(--status-fail)]"
                        >
                          <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>Revoke</span>
                        </button>
                      ) : null}
                    </li>
                  ))
                )}
              </ul>
            </>
          )}
        </section>

        {/* Organization Members & RBAC */}
        {isOrg ? (
          <section className="space-y-3 rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-4">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />
              <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                Organization members &amp; RBAC
              </h2>
            </div>
            <ul className="divide-y divide-[var(--border-whisper)] rounded-lg border border-[var(--border-whisper)] bg-[var(--bg-canvas)]">
              {members.map((m) => (
                <li
                  key={m.memberId}
                  className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                >
                  <div>
                    <p className="text-[13px] font-medium text-[var(--ink-primary)]">{m.name}</p>
                    <p className="font-mono text-[11px] text-[var(--ink-secondary)]">{m.email}</p>
                  </div>
                  {m.role === "owner" || !isAdmin ? (
                    <span className="rounded bg-[var(--bg-subtle)] px-2.5 py-1 font-mono text-[11px] text-[var(--ink-primary)]">
                      {m.role}
                    </span>
                  ) : (
                    <select
                      aria-label={`Role for ${m.email}`}
                      value={m.role}
                      onChange={(e) =>
                        void handleRoleChange(
                          m.memberId,
                          e.target.value as "admin" | "approver" | "viewer"
                        )
                      }
                      className="min-h-[36px] rounded border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-2.5 font-mono text-[12px] text-[var(--ink-primary)]"
                    >
                      <option value="admin">admin</option>
                      <option value="approver">approver</option>
                      <option value="viewer">viewer</option>
                    </select>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}
