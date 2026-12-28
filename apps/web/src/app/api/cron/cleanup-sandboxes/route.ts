import { type NextRequest, NextResponse } from "next/server";
import { sweepExpiredSandboxes } from "@/dal/sandbox";
import { refuseUnlessCron } from "@/lib/cron-auth";

async function handleCleanup(request: NextRequest) {
  const refusal = refuseUnlessCron(request);
  if (refusal) return refusal;

  const summary = await sweepExpiredSandboxes();
  return NextResponse.json({
    ok: true,
    ...summary,
    timestamp: new Date().toISOString(),
  });
}

// Vercel Cron invokes scheduled jobs via GET; POST retained for manual admin triggers
export async function GET(request: NextRequest) {
  return handleCleanup(request);
}

export async function POST(request: NextRequest) {
  return handleCleanup(request);
}