import { describe, expect, it } from "vitest";
import { normalizeTestDatabaseUrl } from "../../../scripts/test-environment";

describe("test database URL normalization", () => {
  it("requires explicit TLS verification for Neon URLs", () => {
    const neon = new URL(normalizeTestDatabaseUrl("postgresql://user:pass@ep-test.us-east-2.aws.neon.tech/db"));
    expect(neon.searchParams.get("sslmode")).toBe("verify-full");

    const verified = new URL(normalizeTestDatabaseUrl("postgresql://user:pass@ep-test.us-east-2.aws.neon.tech/db?sslmode=verify-full"));
    expect(verified.searchParams.get("sslmode")).toBe("verify-full");
  });
});
