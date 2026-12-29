import { spawnSync } from "node:child_process";

/**
 * Runs at the end of a build. Only a production build on Vercel applies pending migrations, with the
 * settings of that environment. If one fails, the build fails and the version that is online stays.
 *
 * RELEASE_BACKFILL is for one release at a time: "report" counts the older rows that db:backfill would
 * update, "apply" updates them. Remove it afterwards. Never set it in the release that changes
 * SECRET_ENCRYPTION_KEYS: the version still online could not open the values.
 */
function run(...args: string[]): boolean {
  return spawnSync(process.execPath, ["--import", "tsx", ...args], { stdio: "inherit" }).status === 0;
}

if (process.env.VERCEL_ENV === "production") {
  const task = process.env.RELEASE_BACKFILL?.trim();
  const migrated = run("src/db/migrate.ts");
  const filled =
    migrated && (task === "report" || task === "apply")
      ? run("--conditions=react-server", "scripts/backfill.ts", ...(task === "apply" ? ["--apply"] : []))
      : true;
  if (!migrated || !filled) process.exitCode = 1;
} else {
  console.log("[migrate] Skipped: not a production build on Vercel.");
}
