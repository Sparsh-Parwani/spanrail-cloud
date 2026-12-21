"use client";

import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export interface SecretFieldProps {
  label: string;
  /**
   * The freshly created secret. Pass it only at creation time. After the user dismisses the
   * field the value is dropped from the DOM and never rendered again, even if the prop stays set.
   */
  secret: string | null;
  /** Non-secret display parts for the masked state, e.g. "sr_live_" and "a1b2". */
  prefix?: string;
  last4?: string;
  /** Seconds before a revealed secret is hidden again. 0 disables auto-hide. */
  revealSeconds?: number;
  description?: string;
  className?: string;
  /** Fired once when the user confirms they stored the secret. */
  onDismiss?: () => void;
}

export function SecretField({
  label,
  secret,
  prefix = "",
  last4 = "",
  revealSeconds = 30,
  description = "This is the only time the key is shown. Copy it now and store it somewhere safe.",
  className,
  onDismiss,
}: SecretFieldProps) {
  const uid = useId();
  const [dismissed, setDismissed] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState<"idle" | "ok" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const live = secret !== null && !dismissed;

  // Auto-hide a revealed secret so it does not sit on screen.
  useEffect(() => {
    if (!revealed || revealSeconds <= 0) return;
    timer.current = setTimeout(() => setRevealed(false), revealSeconds * 1000);
    return () => clearTimeout(timer.current);
  }, [revealed, revealSeconds]);

  async function copy() {
    if (secret === null) return;
    try {
      await navigator.clipboard.writeText(secret);
      setCopied("ok");
    } catch {
      setCopied("failed");
    }
  }

  function dismiss() {
    setRevealed(false);
    setDismissed(true);
    setCopied("idle");
    onDismiss?.();
  }

  const masked = `${prefix}${"\u2022".repeat(16)}${last4}`;
  const btn =
    "inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-line bg-subtle px-3 text-[13px] font-medium text-ink-primary [@media(hover:hover)]:hover:border-line-hover";

  return (
    <div className={cn("space-y-2", className)}>
      <label htmlFor={`${uid}-input`} className="block text-[13px] font-medium text-ink-primary">
        {label}
      </label>

      <div className="flex flex-wrap gap-2">
        <input
          id={`${uid}-input`}
          readOnly
          // Native password type keeps managers and screenshots honest; only revealed on request.
          type={live && revealed ? "text" : "password"}
          value={live ? (secret ?? "") : masked}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-lpignore="true"
          aria-describedby={`${uid}-desc`}
          className="min-h-11 min-w-0 flex-1 rounded-md border border-control bg-canvas px-3 font-mono text-base text-ink-primary"
        />
        {live ? (
          <>
            <button type="button" className={btn} aria-pressed={revealed} onClick={() => setRevealed((r) => !r)}>
              {revealed ? "Hide" : "Reveal"}
            </button>
            <button type="button" className={btn} onClick={copy}>
              Copy
            </button>
          </>
        ) : null}
      </div>

      <p id={`${uid}-desc`} className="text-[12px] text-ink-secondary">
        {live ? description : "Stored securely. It cannot be shown again; create a new key if you lost it."}
      </p>

      <p role="status" className="min-h-4 text-[12px] text-ink-secondary">
        {copied === "ok" ? "Copied to clipboard." : copied === "failed" ? "Copy failed. Reveal the key and copy it manually." : ""}
      </p>

      {live ? (
        <button
          type="button"
          onClick={dismiss}
          className="inline-flex min-h-11 items-center rounded-md bg-brand px-3.5 text-[13px] font-semibold text-brand-ink"
        >
          I have stored this key
        </button>
      ) : null}
    </div>
  );
}
