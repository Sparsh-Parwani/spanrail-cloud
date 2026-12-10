import crypto from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { sweepExpiredSandboxes } from "@/dal/sandbox";

function verifyBearerSecret(authHeader: string | null, expectedSecret: string): boolean {
  if (!authHeader) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const supplied = match?.[1]?.trim();
  if (!supplied) return false;

  const suppliedBuf = Buffer.from(supplied, "utf8");
  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  if (suppliedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(suppliedBuf, expectedBuf);
}

async function handleCleanup(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret) {
    return NextResponse.json(
      { error: "CRON_SECRET is not configured on this server." },
      { status: 503 }
    );
  }

  if (!verifyBearerSecret(request.headers.get("authorization"), cronSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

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