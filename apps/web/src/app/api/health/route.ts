import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db, pingDatabase } from "@/db";
import { traces } from "@/db/schema";

export async function GET() {
  try {
    await pingDatabase();
    const [fixtureRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(traces)
      .where(eq(traces.isFixtureBase, true));

    return NextResponse.json(
      {
        status: "ok",
        db: "connected",
        fixtureRows: fixtureRow?.count ?? 0,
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