import { spawnSync } from "node:child_process";

/**
 * Runs at the end of a build. Only a production build on Vercel applies pending migrations, with the
 * settings of that environment. If one fails, the build fails and the version that is online stays.
 */
if (process.env.VERCEL_ENV === "production") {
  const result = spawnSync(process.execPath, ["--import", "tsx", "src/db/migrate.ts"], { stdio: "inherit" });
  process.exitCode = result.status ?? 1;
} else {
  console.log("[migrate] Skipped: not a production build on Vercel.");
}
