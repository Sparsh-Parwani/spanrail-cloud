import { sql } from "drizzle-orm";
import type { createDirectDb } from "./client";

/** The substring search needs an extension and three indexes that Drizzle does not manage. */
export async function ensureTrigramIndexes(db: ReturnType<typeof createDirectDb>["db"]) {
  await db.execute(
    sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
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
}
