import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type SpanrailDb = NodePgDatabase<typeof schema>;

type GlobalDbCache = {
  spanrailPool?: Pool;
  spanrailDb?: SpanrailDb;
};

const globalForDb = globalThis as unknown as GlobalDbCache;

export function createPool(connectionString: string, maxConnections = 10): Pool {
  return new Pool({
    connectionString,
    max: maxConnections,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 10_000,
  });
}

export function getPool(): Pool {
  if (globalForDb.spanrailPool) {
    return globalForDb.spanrailPool;
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured.");
  }
  const pool = createPool(connectionString, 10);
  globalForDb.spanrailPool = pool;
  return pool;
}

export function getDb(): SpanrailDb {
  if (globalForDb.spanrailDb) {
    return globalForDb.spanrailDb;
  }
  const db = drizzle(getPool(), { schema });
  globalForDb.spanrailDb = db;
  return db;
}

export function createDirectDb(): { db: SpanrailDb; pool: Pool } {
  const connectionString = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL_UNPOOLED (or DATABASE_URL) is not configured.");
  }
  const pool = createPool(connectionString, 4);
  const db = drizzle(pool, { schema });
  return { db, pool };
}