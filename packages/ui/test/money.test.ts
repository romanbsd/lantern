import { describe, expect, it } from "vitest";
import { microsToUsd, usdToMicros } from "../src/money.js";

describe("money formatting", () => {
  it("round-trips USD amounts to micros and back", () => {
    expect(usdToMicros("12.5")).toBe("12500000");
    expect(usdToMicros("0.01")).toBe("10000");
    expect(usdToMicros("250")).toBe("250000000");
    expect(usdToMicros("1.")).toBe("1000000");
    expect(usdToMicros("0.000001")).toBe("1");
    expect(microsToUsd("12500000")).toBe("12.5");
    expect(microsToUsd("10000")).toBe("0.01");
    expect(microsToUsd("0")).toBe("0");
    expect(microsToUsd("1000001")).toBe("1.000001");
  });

  it("rejects invalid or out-of-range values", () => {
    expect(usdToMicros("1,000")).toBeNull();
    expect(usdToMicros("1.1234567")).toBeNull();
    expect(usdToMicros("-5")).toBeNull();
    expect(usdToMicros("abc")).toBeNull();
    expect(usdToMicros("")).toBeNull();
  });
});
