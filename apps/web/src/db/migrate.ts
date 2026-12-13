import { config as loadEnv } from "dotenv";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDirectDb } from "./client";

loadEnv({ path: [".env.local", ".env"] });

async function main() {
  const { db, pool } = createDirectDb();
  try {
    await migrate(db, { migrationsFolder: "./drizzle" });
    console.log("[migrate] All Drizzle migrations verified/applied cleanly.");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[migrate] Failed:", err);
  process.exitCode = 1;
});