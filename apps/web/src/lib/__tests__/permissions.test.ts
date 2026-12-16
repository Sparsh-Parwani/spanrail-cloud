import { describe, expect, it } from "vitest";
import {
  canOrgRolePerform,
  canSandboxPerform,
  sanitizeCallbackUrl,
} from "@/lib/permissions";

describe("RBAC permissions & open-redirect sanitizer", () => {
  it("denies viewer all mutations while permitting telemetry reads", () => {
    expect(canOrgRolePerform("viewer", "trace:read")).toBe(true);
    expect(canOrgRolePerform("viewer", "hitl:read")).toBe(true);
    expect(canOrgRolePerform("viewer", "hitl:decide")).toBe(false);
    expect(canOrgRolePerform("viewer", "trace:annotate")).toBe(false);
    expect(canOrgRolePerform("viewer", "apiKey:manage")).toBe(false);
    expect(canOrgRolePerform("viewer", "policy:update")).toBe(false);
  });

  it("allows approver HITL decisions and evals but denies admin capabilities", () => {
    expect(canOrgRolePerform("approver", "hitl:decide")).toBe(true);
    expect(canOrgRolePerform("approver", "eval:run")).toBe(true);
    expect(canOrgRolePerform("approver", "policy:update")).toBe(false);
    expect(canOrgRolePerform("approver", "apiKey:manage")).toBe(false);
    expect(canOrgRolePerform("approver", "billing:manage")).toBe(false);
  });

  it("restricts sandbox from org API keys and org billing checkout", () => {
    expect(canSandboxPerform("hitl:decide")).toBe(true);
    expect(canSandboxPerform("billing:replay_test")).toBe(true);
    expect(canSandboxPerform("apiKey:manage")).toBe(false);
    expect(canSandboxPerform("billing:manage")).toBe(false);
  });

  it("blocks external URLs and protocol-relative open redirects", () => {
    expect(sanitizeCallbackUrl("/hitl?tab=pending")).toBe("/hitl?tab=pending");
    expect(sanitizeCallbackUrl("https://evil.example/phish")).toBe("/");
    expect(sanitizeCallbackUrl("//evil.example/phish")).toBe("/");
    expect(sanitizeCallbackUrl("/api/sandbox/bootstrap")).toBe("/");
    for (const control of ["\n", "\r", "\t", "\\", "\u0000"]) {
      expect(sanitizeCallbackUrl(`/${control}/evil.example`)).toBe("/");
      const encoded = control.charCodeAt(0).toString(16).padStart(2, "0");
      expect(sanitizeCallbackUrl(decodeURIComponent(`/%${encoded}/evil.example`))).toBe("/");
    }
    expect(sanitizeCallbackUrl("/safe/../hitl?checkpoint=abc#review")).toBe("/hitl?checkpoint=abc#review");
  });
});
