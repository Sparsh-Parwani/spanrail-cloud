import { config as loadEnv } from "dotenv";
import { createDirectDb } from "./client";
import { ensureTrigramIndexes } from "./trigram-indexes";

loadEnv({ path: [".env.local", ".env"] });

async function main() {
  const { db, pool } = createDirectDb();
  try {
    await ensureTrigramIndexes(db);
    console.log("[db] pg_trgm extension and trigram GIN indexes verified.");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[db] Extension setup failed:", err);
  process.exitCode = 1;
});