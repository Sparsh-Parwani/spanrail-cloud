"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { domMax, LazyMotion, MotionConfig } from "framer-motion";
import { useState } from "react";
import { Toaster } from "sonner";
import { useBreakpoint } from "@/lib/use-breakpoint";

function ResponsiveToaster() {
  const tier = useBreakpoint();
  const isPhone = tier === "phone";

  return (
    <Toaster
      theme="dark"
      position={isPhone ? "top-center" : "bottom-right"}
      offset={isPhone ? 60 : 16}
      toastOptions={{
        classNames: {
          toast:
            "!bg-[var(--bg-surface-solid)] !text-[var(--ink-primary)] !border !border-[var(--border-hover)] !shadow-none !rounded-lg !font-sans",
          title: "!text-[13px] !font-medium !text-[var(--ink-primary)]",
          description: "!text-[12px] !text-[var(--ink-secondary)]",
          actionButton:
            "!bg-[var(--accent-brand)] !text-[var(--accent-brand-ink)] !font-medium !rounded-md",
        },
      }}
    />
  );
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      })
  );

  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
      <LazyMotion features={domMax} strict>
        {children}
        <ResponsiveToaster />
      </LazyMotion>
      </MotionConfig>
    </QueryClientProvider>
  );
}