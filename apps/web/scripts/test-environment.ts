import { config } from "dotenv";
import { readFileSync, existsSync } from "node:fs";
import { parse } from "dotenv";
import { createHash } from "node:crypto";

/** SHA-256 of "host/database" of the live database, without "-pooler". Tests must never write there, wherever they run. */
const LIVE_DATABASE = "a1f7e467666b4864d4663c74b5512357b12145d3778d8de7ec3e992615dcb27a";

export function isLiveDatabase(raw: string, live = LIVE_DATABASE): boolean {
  const url = new URL(raw);
  const name = `${url.hostname.replace("-pooler.", ".")}${url.pathname}`;
  return createHash("sha256").update(name).digest("hex") === live;
}

export function normalizeTestDatabaseUrl(raw: string) {
  const url = new URL(raw);
  // Neon test connections must use explicit TLS hostname verification.
  if (url.hostname.endsWith(".neon.tech") && url.searchParams.get("sslmode") !== "verify-full") {
    url.searchParams.set("sslmode", "verify-full");
  }
  return url.toString();
}

export function configureTestDatabase() {
  config({ path: ".env.test.local", quiet: true });
  const raw = process.env.TEST_DATABASE_URL;
  if (!raw) throw new Error("TEST_DATABASE_URL is required. Production DATABASE_URL is never a test fallback.");
  const normalizedRaw = normalizeTestDatabaseUrl(raw);
  if (isLiveDatabase(normalizedRaw)) {
    throw new Error("TEST_DATABASE_URL is the live database. Point it at the Neon test branch.");
  }
  const test = new URL(normalizedRaw);
  const production = existsSync(".env.local") ? parse(readFileSync(".env.local")) : {};
  for (const candidate of [production.DATABASE_URL, production.DATABASE_URL_UNPOOLED, ...(process.env.SPANRAIL_TEST_ENVIRONMENT === "1" ? [] : [process.env.DATABASE_URL, process.env.DATABASE_URL_UNPOOLED])]) {
    if (!candidate) continue;
    const deployed = new URL(candidate);
    const normalizeHost = (host: string) => host.replace("-pooler.", ".");
    if (normalizeHost(test.hostname) === normalizeHost(deployed.hostname) && test.pathname === deployed.pathname) {
      throw new Error("Test database matches the application database. Refusing database/browser writes.");
    }
  }
  if (!/^postgres(ql)?:$/.test(test.protocol)) throw new Error("Test URL must use PostgreSQL.");
  process.env.SPANRAIL_TEST_ENVIRONMENT = "1";
  process.env.DATABASE_URL = normalizedRaw;
  process.env.DATABASE_URL_UNPOOLED = normalizedRaw;
  // Integration/browser jobs never use real provider, OAuth or billing credentials.
  for (const key of ["GOOGLE_GENERATIVE_AI_API_KEY", "POLAR_ACCESS_TOKEN", "POLAR_WEBHOOK_SECRET", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"]) process.env[key] = "";
  process.env.BETTER_AUTH_URL = "http://127.0.0.1:3000";
  process.env.NEXT_PUBLIC_APP_URL = "http://127.0.0.1:3000";
  return normalizedRaw;
}
