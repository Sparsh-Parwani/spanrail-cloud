"use client";

import { Github, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { sanitizeCallbackUrl } from "@/lib/permissions";

export function AuthCard({
  mode,
  githubEnabled,
  callbackUrl,
}: {
  mode: "sign-in" | "sign-up";
  githubEnabled: boolean;
  callbackUrl: string;
}) {
  const router = useRouter();
  const safeNext = sanitizeCallbackUrl(callbackUrl, "/");

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const nameRef = useRef<HTMLInputElement | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === "sign-up" && name.trim().length < 2) {
      setError("Enter your name (at least 2 characters).");
      nameRef.current?.focus();
      return;
    }
    if (!email.includes("@")) {
      setError("Enter a valid work email address.");
      emailRef.current?.focus();
      return;
    }
    if (password.length < 10) {
      setError("Password must be at least 10 characters.");
      passwordRef.current?.focus();
      return;
    }

    setPending(true);
    try {
      if (mode === "sign-up") {
        const res = await authClient.signUp.email({
          name: name.trim(),
          email: email.trim(),
          password,
          callbackURL: safeNext,
        });
        if (res.error) {
          setError(res.error.message || "Unable to create account.");
          setPending(false);
          return;
        }
      } else {
        const res = await authClient.signIn.email({
          email: email.trim(),
          password,
          callbackURL: safeNext,
        });
        if (res.error) {
          setError(res.error.message || "Invalid email or password.");
          setPending(false);
          return;
        }
      }

      router.push(safeNext);
      router.refresh();
    } catch {
      setError("Authentication request failed. Check your connection and try again.");
      setPending(false);
    }
  };

  const handleGithub = async () => {
    setError(null);
    setPending(true);
    try {
      await authClient.signIn.social({
        provider: "github",
        callbackURL: safeNext,
      });
    } catch {
      setError("Unable to start GitHub OAuth sign-in.");
      setPending(false);
    }
  };

  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg-canvas)] px-4 py-8">
      <div className="w-full max-w-[420px] rounded-xl border border-[var(--border-whisper)] bg-[var(--bg-surface-solid)] p-6">
        <div className="space-y-1">
          <p translate="no" className="font-mono text-[12px] font-medium text-[var(--accent-brand-text)]">
            Spanrail Cloud
          </p>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
            {mode === "sign-in" ? "Sign in to your workspace" : "Create persistent organization"}
          </h1>
          <p className="text-[13px] text-[var(--ink-secondary)]">
            {mode === "sign-in"
              ? "Access multi-tenant traces, sr_live_* SDK keys, and Polar.sh billing."
              : "Provision an isolated organization with owner RBAC and hashed SDK keys."}
          </p>
        </div>

        {error ? (
          <div
            role="alert"
            className="mt-4 rounded-md border border-[rgba(248,113,113,0.38)] bg-[var(--status-fail-badge-bg)] px-3 py-2 text-[12px] text-[var(--status-fail)]"
          >
            {error}
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-3.5" noValidate>
          {mode === "sign-up" ? (
            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">Full name</span>
              <input
                ref={nameRef}
                type="text"
                name="name"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[16px] text-[var(--ink-primary)] sm:text-[14px]"
              />
            </label>
          ) : null}

          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-[var(--ink-secondary)]">Email</span>
            <input
              ref={emailRef}
              type="email"
              name="email"
              inputMode="email"
              autoComplete="email"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[16px] text-[var(--ink-primary)] sm:text-[14px]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
              Password (min 10 chars)
            </span>
            <input
              ref={passwordRef}
              type="password"
              name="password"
              autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={10}
              className="min-h-[44px] w-full rounded-md border border-[var(--border-whisper)] bg-[var(--bg-subtle)] px-3 text-[16px] text-[var(--ink-primary)] sm:text-[14px]"
            />
          </label>

          <button
            type="submit"
            disabled={pending}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md bg-[var(--accent-brand)] px-4 text-[14px] font-semibold text-[var(--accent-brand-ink)] active:scale-[0.98] disabled:opacity-50 [@media(hover:hover)]:hover:bg-[var(--accent-brand-hover)]"
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            <span>{mode === "sign-in" ? "Sign in" : "Create workspace"}</span>
          </button>
        </form>

        {githubEnabled ? (
          <div className="mt-4 border-t border-[var(--border-whisper)] pt-4">
            <button
              type="button"
              disabled={pending}
              onClick={() => void handleGithub()}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md border border-[var(--border-hover)] bg-[var(--bg-subtle)] px-4 text-[13px] font-medium text-[var(--ink-primary)] disabled:opacity-50 [@media(hover:hover)]:hover:bg-[var(--bg-raised)]"
            >
              <Github className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Continue with GitHub</span>
            </button>
          </div>
        ) : null}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-whisper)] pt-4 text-[12px] text-[var(--ink-secondary)]">
          {mode === "sign-in" ? (
            <Link href="/sign-up" className="text-[var(--accent-brand-text)] hover:underline">
              Create an account
            </Link>
          ) : (
            <Link href="/sign-in" className="text-[var(--accent-brand-text)] hover:underline">
              Already have an account? Sign in
            </Link>
          )}
          <Link href="/" className="text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
            Continue in sandbox
          </Link>
        </div>
      </div>
    </main>
  );
}