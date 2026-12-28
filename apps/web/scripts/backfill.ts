import { config as loadEnv } from "dotenv";

loadEnv({ path: [".env.local", ".env"], quiet: true });

/** Brings rows from before migrations 0005 to 0008 up to date. Without --apply it only counts. */
async function main() {
  const apply = process.argv.includes("--apply");
  const { getPool } = await import("../src/db");
  const { getSealingObstacle, sealStoredValues, settleDecidedRequests } = await import("../src/dal/stored-rows");
  const target = new URL(process.env.DATABASE_URL ?? "");
  console.log(`[backfill] ${apply ? "Writing to" : "Dry run on"} ${target.hostname}${target.pathname}`);
  try {
    const found = await sealStoredValues({ apply: false });
    console.log("[backfill] workspace values:", found.workspaces);
    console.log("[backfill] request values:", found.requests);
    const obstacle = getSealingObstacle(found);
    if (obstacle) {
      console.error(`[backfill] Nothing was written. ${obstacle}`);
      process.exitCode = 1;
      return;
    }
    if (apply) await sealStoredValues({ apply });
    console.log("[backfill] request traces closed:", await settleDecidedRequests({ apply }));
  } finally {
    await getPool().end();
  }
}

main().catch((error: unknown) => {
  console.error("[backfill] Failed:", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
});
