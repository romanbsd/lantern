import { describe, expect, it } from "vitest";
import { canonicalJson, canonicalSha256 } from "../src/index.js";

describe("canonical JSON", () => {
  it("sorts object keys recursively while preserving array order", () => {
    expect(canonicalJson({ z: 1, a: { y: 2, x: [3, 1] } })).toBe(
      '{"a":{"x":[3,1],"y":2},"z":1}',
    );
    expect(canonicalSha256({ b: 2, a: 1 })).toBe(
      canonicalSha256({ a: 1, b: 2 }),
    );
  });

  it.each([
    undefined,
    1n,
    Symbol("x"),
    () => undefined,
    { omitted: undefined },
    { invalid: Number.NaN },
  ])("rejects non-JSON value %s", (value) =>
    expect(() => canonicalJson(value)).toThrow(/JSON serializable/),
  );
});
