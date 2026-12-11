import { config as loadEnv } from "dotenv";
import { sql } from "drizzle-orm";
import { createDirectDb } from "./client";

loadEnv({ path: [".env.local", ".env"] });

async function main() {
  const { db, pool } = createDirectDb();
  try {
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
    await db.execute(
      sql`ALTER TABLE guardrail_policies ADD COLUMN IF NOT EXISTS webhook_signing_secret text`
    );
    await db.execute(
      sql`ALTER TABLE hitl_checkpoints ADD COLUMN IF NOT EXISTS callback_secret text`
    );
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS idx_traces_ext_trgm ON traces USING gin (external_trace_id gin_trgm_ops)`
    );
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS idx_traces_svc_trgm ON traces USING gin (service_name gin_trgm_ops)`
    );
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS idx_traces_model_trgm ON traces USING gin (model gin_trgm_ops)`
    );
    console.log("[db] pg_trgm extension, webhook secret columns, and trigram GIN indexes verified.");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[db] Extension setup failed:", err);
  process.exitCode = 1;
});