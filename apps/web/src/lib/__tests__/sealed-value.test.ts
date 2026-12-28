import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { getEncryptionKeys, needsSealing, openValue, sealValue, type SealContext } from "@/lib/sealed-value";

const newKey = () => randomBytes(32).toString("base64");
const first = newKey();
const context: SealContext = { purpose: "workspace-signing", tenantKey: "org:a", rowId: "row-1" };

beforeEach(() => { vi.stubEnv("SECRET_ENCRYPTION_KEYS", `1:${first}`); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("sealed values", () => {
  it("open again, differ from the value and differ each time", () => {
    const sealed = sealValue("whsec_example", context);
    expect(sealed).not.toContain("whsec_example");
    expect(sealValue("whsec_example", context)).not.toBe(sealed);
    expect(openValue(sealed, context)).toBe("whsec_example");
  });

  it("do not open after any part was changed", () => {
    const parts = sealValue("whsec_example", context).split(".");
    for (const index of [3, 4, 5]) {
      const changed = [...parts];
      changed[index] = (changed[index]![0] === "A" ? "B" : "A") + changed[index]!.slice(1);
      expect(() => openValue(changed.join("."), context)).toThrow("does not belong to this row or was changed");
    }
    const shortTag = [...parts];
    shortTag[4] = Buffer.from(shortTag[4]!, "base64url").subarray(0, 4).toString("base64url");
    expect(() => openValue(shortTag.join("."), context)).toThrow("was changed");
  });

  it("do not open for another workspace, row or purpose", () => {
    const sealed = sealValue("whsec_example", context);
    for (const other of [{ tenantKey: "org:b" }, { rowId: "row-2" }, { purpose: "request-signing" as const }]) {
      expect(() => openValue(sealed, { ...context, ...other })).toThrow("does not belong to this row");
    }
  });

  it("stay readable while a key is replaced, and are sealed again with the new one", () => {
    const old = sealValue("whsec_example", context);
    expect(needsSealing(old)).toBe(false);
    vi.stubEnv("SECRET_ENCRYPTION_KEYS", `2:${newKey()},1:${first}`);
    expect(needsSealing(old)).toBe(true);
    expect(openValue(old, context)).toBe("whsec_example");
    const renewed = sealValue("whsec_example", context);
    expect(needsSealing(renewed)).toBe(false);
    vi.stubEnv("SECRET_ENCRYPTION_KEYS", `2:${newKey()}`);
    expect(() => openValue(old, context)).toThrow("not configured");
    expect(() => openValue(renewed, context)).toThrow("was changed");
  });

  it("read an older row as it is until strict mode is on", () => {
    expect(needsSealing("whsec_example")).toBe(true);
    expect(openValue("whsec_example", context)).toBe("whsec_example");
    vi.stubEnv("SECRET_ENCRYPTION_STRICT", "true");
    expect(() => openValue("whsec_example", context)).toThrow("not sealed");
  });

  it("refuse a missing or malformed key without repeating it", () => {
    vi.stubEnv("SECRET_ENCRYPTION_KEYS", "");
    expect(() => getEncryptionKeys()).toThrow("SECRET_ENCRYPTION_KEYS is not set");
    for (const raw of ["c2hvcnQ=", "1:c2hvcnQ=", `1:${first},1:${newKey()}`, first]) {
      vi.stubEnv("SECRET_ENCRYPTION_KEYS", raw);
      expect(() => getEncryptionKeys()).toThrow("must hold entries like");
      try { getEncryptionKeys(); } catch (error) { expect(String(error)).not.toContain(raw); }
    }
  });

  it("are required before a production server starts, and not for a build", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "postgresql://unit");
    vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
    vi.stubEnv("SANDBOX_COOKIE_SECRET", randomBytes(32).toString("hex"));
    vi.stubEnv("SECRET_ENCRYPTION_KEYS", "");
    const { getServerEnv } = await import("@/lib/env");
    expect(() => getServerEnv()).toThrow("SECRET_ENCRYPTION_KEYS is not set");
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    expect(() => getServerEnv()).not.toThrow();
  });
});
