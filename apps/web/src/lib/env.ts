import "server-only";
import { z } from "zod";
import { getEncryptionKeys } from "@/lib/sealed-value";

const DEV_ONLY_AUTH_SECRET = "dev_only_local_better_auth_secret_32bytes_min";
const DEV_ONLY_SANDBOX_SECRET = "dev_only_local_sandbox_cookie_secret_32bytes";

const PLACEHOLDER_MARKERS = [
  "replace-with",
  "replace_me",
  "change_me",
  "unconfigured_placeholder",
  "dev_only",
];

function isStrongSecret(val: string | undefined): val is string {
  if (!val) return false;
  const trimmed = val.trim();
  if (trimmed.length < 32) return false;
  const lower = trimmed.toLowerCase();
  return !PLACEHOLDER_MARKERS.some((marker) => lower.includes(marker));
}

function isProductionRuntime(): boolean {
  return (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  );
}

const serverEnvSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  DATABASE_URL_UNPOOLED: z.string().min(1).optional(),
  BETTER_AUTH_SECRET: z.string().optional(),
  BETTER_AUTH_URL: z.string().url().optional(),
  NEXT_PUBLIC_APP_URL: z.string().url().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  POLAR_ACCESS_TOKEN: z.string().optional(),
  POLAR_WEBHOOK_SECRET: z.string().optional(),
  POLAR_PRO_PRODUCT_ID: z.string().optional(),
  POLAR_SCALE_PRODUCT_ID: z.string().optional(),
  POLAR_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  GEMINI_MODEL_ID: z.string().default("gemini-3.8-flash"),
  SANDBOX_COOKIE_SECRET: z.string().optional(),
  CRON_SECRET: z.string().optional(),
  SECRET_ENCRYPTION_KEYS: z.string().optional(),
  SECRET_ENCRYPTION_STRICT: z.enum(["true", "false", ""]).optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cachedEnv: ServerEnv | null = null;
let warnedDevSecrets = false;

export function getServerEnv(): ServerEnv {
  if (cachedEnv) {
    return cachedEnv;
  }
  const parsed = serverEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const flattened = z.flattenError(parsed.error);
    throw new Error(
      `Invalid server environment configuration: ${JSON.stringify(flattened.fieldErrors)}`
    );
  }

  if (isProductionRuntime()) {
    if (!isStrongSecret(parsed.data.BETTER_AUTH_SECRET)) {
      throw new Error(
        "BETTER_AUTH_SECRET must be set to a cryptographically strong value (>= 32 chars) in production."
      );
    }
    if (!isStrongSecret(parsed.data.SANDBOX_COOKIE_SECRET)) {
      throw new Error(
        "SANDBOX_COOKIE_SECRET must be set to a cryptographically strong value (>= 32 chars) in production."
      );
    }
    getEncryptionKeys();
  } else if (
    !warnedDevSecrets &&
    (!isStrongSecret(parsed.data.BETTER_AUTH_SECRET) ||
      !isStrongSecret(parsed.data.SANDBOX_COOKIE_SECRET))
  ) {
    warnedDevSecrets = true;
    console.warn(
      "[env] Using non-production dev secret fallback. Set >= 32-char BETTER_AUTH_SECRET and SANDBOX_COOKIE_SECRET before deploying."
    );
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

export function getBetterAuthSecret(): string {
  const raw = process.env.BETTER_AUTH_SECRET?.trim();
  if (raw && raw.length >= 32 && !PLACEHOLDER_MARKERS.some((m) => raw.toLowerCase().includes(m))) {
    return raw;
  }
  if (isProductionRuntime()) {
    throw new Error(
      "BETTER_AUTH_SECRET is missing or weak in production runtime."
    );
  }
  return raw && raw.length >= 16 ? raw : DEV_ONLY_AUTH_SECRET;
}

export function getSandboxCookieSecret(): string {
  const raw = process.env.SANDBOX_COOKIE_SECRET?.trim();
  if (raw && raw.length >= 32 && !PLACEHOLDER_MARKERS.some((m) => raw.toLowerCase().includes(m))) {
    return raw;
  }
  if (isProductionRuntime()) {
    throw new Error(
      "SANDBOX_COOKIE_SECRET is missing or weak in production runtime."
    );
  }
  return raw && raw.length >= 16 ? raw : DEV_ONLY_SANDBOX_SECRET;
}

export function isPolarWebhookConfigured(): boolean {
  const secret = process.env.POLAR_WEBHOOK_SECRET?.trim() ?? "";
  if (secret.length < 16) return false;
  const lower = secret.toLowerCase();
  return !PLACEHOLDER_MARKERS.some((m) => lower.includes(m));
}

export function getPolarWebhookSecretOrNull(): string | null {
  if (!isPolarWebhookConfigured()) return null;
  return process.env.POLAR_WEBHOOK_SECRET!.trim();
}

export function getAppBaseUrl(): string {
  return (
    process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "") ||
    process.env.BETTER_AUTH_URL?.trim().replace(/\/+$/, "") ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : undefined) ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined) ||
    "http://localhost:3000"
  );
}

export function getTrustedOrigins(): string[] {
  const origins = new Set<string>();
  const candidates = [
    process.env.BETTER_AUTH_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
    process.env.VERCEL_BRANCH_URL ? `https://${process.env.VERCEL_BRANCH_URL}` : undefined,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : undefined,
  ];

  // Allow localhost / 127.0.0.1 strictly outside Vercel managed deployments
  if (!process.env.VERCEL) {
    candidates.push("http://localhost:3000", "http://127.0.0.1:3000");
  }

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      origins.add(parsed.origin);
    } catch {
      // Ignore malformed env candidate
    }
  }
  return Array.from(origins);
}