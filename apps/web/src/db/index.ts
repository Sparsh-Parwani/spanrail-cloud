import "server-only";
import { sql } from "drizzle-orm";
import { getDb, getPool, type SpanrailDb } from "./client";
import * as schema from "./schema";

export const db: SpanrailDb = new Proxy({} as SpanrailDb, {
  get(_target, prop, receiver) {
    const instance = getDb();
    const value = Reflect.get(instance, prop, receiver);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});

export { getPool, schema };
export type { SpanrailDb };

export async function pingDatabase(): Promise<boolean> {
  await getDb().execute(sql`SELECT 1`);
  return true;
}