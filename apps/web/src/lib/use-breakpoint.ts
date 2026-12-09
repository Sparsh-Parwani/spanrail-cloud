"use client";

import { useSyncExternalStore } from "react";

export type BreakpointTier = "phone" | "tablet" | "desktop";

let currentTier: BreakpointTier = "desktop";
const listeners = new Set<() => void>();
let initialized = false;

function computeTier(): BreakpointTier {
  if (typeof window === "undefined") return "desktop";
  if (window.matchMedia("(max-width: 767px)").matches) return "phone";
  if (window.matchMedia("(min-width: 1024px)").matches) return "desktop";
  return "tablet";
}

function initMediaQueries() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  currentTier = computeTier();

  const mqPhone = window.matchMedia("(max-width: 767px)");
  const mqDesktop = window.matchMedia("(min-width: 1024px)");

  const handleChange = () => {
    const next = computeTier();
    if (next !== currentTier) {
      currentTier = next;
      for (const listener of listeners) {
        listener();
      }
    }
  };

  mqPhone.addEventListener("change", handleChange);
  mqDesktop.addEventListener("change", handleChange);
}

function subscribe(callback: () => void): () => void {
  initMediaQueries();
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

function getSnapshot(): BreakpointTier {
  initMediaQueries();
  return currentTier;
}

function getServerSnapshot(): BreakpointTier {
  return "desktop";
}

export function useBreakpoint(): BreakpointTier {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}