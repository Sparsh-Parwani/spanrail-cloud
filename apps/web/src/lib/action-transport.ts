import type { ActionResult } from "@/app/actions";

// A rejected response cannot tell us whether the write committed. Callers must
// refresh authoritative state before offering another write.
export async function invokeAction<T>(action: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await action();
  } catch {
    if (typeof window !== "undefined") window.dispatchEvent(new Event("spanrail:unknown-write"));
    return { ok: false, code: "TRANSPORT_UNKNOWN", error: "Connection interrupted. The write outcome is unknown; refreshing saved state before you retry." };
  }
}
