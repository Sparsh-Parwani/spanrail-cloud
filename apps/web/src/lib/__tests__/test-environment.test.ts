import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isLiveDatabase, normalizeTestDatabaseUrl } from "../../../scripts/test-environment";

describe("test database URL normalization", () => {
  it("requires explicit TLS verification for Neon URLs", () => {
    const neon = new URL(normalizeTestDatabaseUrl("postgresql://user:pass@ep-test.us-east-2.aws.neon.tech/db"));
    expect(neon.searchParams.get("sslmode")).toBe("verify-full");

    const verified = new URL(normalizeTestDatabaseUrl("postgresql://user:pass@ep-test.us-east-2.aws.neon.tech/db?sslmode=verify-full"));
    expect(verified.searchParams.get("sslmode")).toBe("verify-full");
  });
});

describe("live database guard", () => {
  const live = createHash("sha256").update("ep-live.us-east-2.aws.neon.tech/app").digest("hex");

  it("recognizes the live database, pooled or direct, whatever the user and settings", () => {
    expect(isLiveDatabase("postgresql://a:b@ep-live.us-east-2.aws.neon.tech/app", live)).toBe(true);
    expect(isLiveDatabase("postgresql://c:d@ep-live-pooler.us-east-2.aws.neon.tech/app?sslmode=require", live)).toBe(true);
  });

  it("lets another branch or database pass", () => {
    expect(isLiveDatabase("postgresql://a:b@ep-test.us-east-2.aws.neon.tech/app", live)).toBe(false);
    expect(isLiveDatabase("postgresql://a:b@ep-live.us-east-2.aws.neon.tech/other", live)).toBe(false);
  });
});
