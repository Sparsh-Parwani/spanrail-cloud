import type { Metadata, Viewport } from "next";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/jetbrains-mono";
import "./globals.css";
import { Providers } from "@/components/providers";
import { getAppBaseUrl } from "@/lib/env";

export const metadata: Metadata = {
  metadataBase: new URL(getAppBaseUrl()),
  title: {
    default: "Spanrail Cloud — AI Agent Observability, HITL Governance & Evals",
    template: "%s · Spanrail Cloud",
  },
  description:
    "Multi-tenant AI agent observability, inline guardrails, real-time Human-in-the-Loop approval queues, and prompt-diff evaluations powered by @spanrail/sdk.",
  authors: [{ name: "Sparsh Parwani" }],
  creator: "Sparsh Parwani",
  openGraph: {
    type: "website",
    siteName: "Spanrail Cloud",
    title: "Spanrail Cloud — AI Agent Observability, HITL Governance & Evals",
    description:
      "10,000-row virtualized Postgres trace ledger, real-time HITL approval queues, prompt-diff evaluations, and zero-dependency @spanrail/sdk.",
  },
  twitter: {
    card: "summary_large_image",
    title: "Spanrail Cloud — AI Agent Observability, HITL Governance & Evals",
    description:
      "Multi-tenant AI agent observability, inline guardrails, real-time HITL approvals, and prompt-diff evaluations.",
  },
};

export const viewport: Viewport = {
  themeColor: "#050b0f",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="bg-[var(--bg-canvas)] text-[var(--ink-primary)] font-sans antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}