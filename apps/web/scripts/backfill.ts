import { config as loadEnv } from "dotenv";

loadEnv({ path: [".env.local", ".env"], quiet: true });

/** Brings rows from before migrations 0005 to 0008 up to date. Without --apply it only counts. */
async function main() {
  const apply = process.argv.includes("--apply");
  const { getPool } = await import("../src/db");
  const { sealStoredValues, settleDecidedRequests } = await import("../src/dal/stored-rows");
  const target = new URL(process.env.DATABASE_URL ?? "");
  console.log(`[backfill] ${apply ? "Writing to" : "Dry run on"} ${target.hostname}${target.pathname}`);
  try {
    const { workspaces, requests } = await sealStoredValues({ apply });
    console.log("[backfill] workspace values:", workspaces);
    console.log("[backfill] request values:", requests);
    console.log("[backfill] request traces closed:", await settleDecidedRequests({ apply }));
    if (workspaces.unreadable + requests.unreadable > 0) process.exitCode = 1;
  } finally {
    await getPool().end();
  }
}

main().catch((error: unknown) => {
  console.error("[backfill] Failed:", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
});
