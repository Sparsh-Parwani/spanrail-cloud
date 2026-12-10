import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db, pingDatabase } from "@/db";
import { traces } from "@/db/schema";

const FIXTURE_COUNT_CACHE_TTL_MS = 60_000;
let cachedFixtureCount: { count: number; fetchedAt: number } | null = null;

export async function GET() {
  try {
    await pingDatabase();

    let fixtureRows: number;
    const now = Date.now();
    if (
      cachedFixtureCount &&
      now - cachedFixtureCount.fetchedAt < FIXTURE_COUNT_CACHE_TTL_MS
    ) {
      fixtureRows = cachedFixtureCount.count;
    } else {
      const [fixtureRow] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(traces)
        .where(eq(traces.isFixtureBase, true));
      fixtureRows = fixtureRow?.count ?? 0;
      cachedFixtureCount = { count: fixtureRows, fetchedAt: now };
    }

    return NextResponse.json(
      {
        status: "ok",
        db: "connected",
        fixtureRows,
        timestamp: new Date().toISOString(),
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("[health] Database check failed:", error);
    return NextResponse.json(
      {
        status: "degraded",
        db: "disconnected",
        fixtureRows: 0,
        timestamp: new Date().toISOString(),
      },
      { status: 503 }
    );
  }
}