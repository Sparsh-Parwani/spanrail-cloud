import { createHash } from "node:crypto";

/**
 * Gives a test run a key when none is set. It follows from the test database's address, so the
 * test server and the database tests can read each other's rows. Never used outside tests.
 */
export function configureTestEncryptionKey(testDatabaseUrl: string) {
  if (process.env.SECRET_ENCRYPTION_KEYS) return;
  process.env.SECRET_ENCRYPTION_KEYS = `test:${createHash("sha256").update(testDatabaseUrl).digest("base64")}`;
}
