import { type NextRequest, NextResponse } from "next/server";
import { expireOverdueEverywhere, sendDueMessages } from "@/dal/hitl-messages";
import { refuseUnlessCron } from "@/lib/cron-auth";

export const maxDuration = 60;
const STOP_AFTER_MS = 40_000;

/** Expires overdue requests and sends every message that is due. Safe to call at any interval. */
async function handleMessages(request: NextRequest) {
  const refusal = refuseUnlessCron(request);
  if (refusal) return refusal;

  const startedMs = Date.now();
  const expired = await expireOverdueEverywhere();
  let tried = 0;
  while (Date.now() - startedMs < STOP_AFTER_MS) {
    const count = await sendDueMessages();
    if (count === 0) break;
    tried += count;
  }
  return NextResponse.json({ ok: true, expired, tried, timestamp: new Date().toISOString() });
}

export async function GET(request: NextRequest) {
  return handleMessages(request);
}

export async function POST(request: NextRequest) {
  return handleMessages(request);
}
