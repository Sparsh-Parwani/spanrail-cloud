import { describe, expect, it } from "vitest";
import { formatConfidence, formatImpact } from "@/lib/format";

describe("values nobody gave", () => {
  it("says so instead of showing a number", () => {
    expect(formatConfidence(null)).toBe("Not given");
    expect(formatImpact(null)).toBe("Not given");
  });
  it("still shows a real zero", () => {
    expect(formatConfidence(0)).toBe("0.0%");
    expect(formatImpact(0)).toBe("$0.00");
  });
});
