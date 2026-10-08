import { describe, expect, it } from "vitest";
import { deterministicUuid } from "../src/deterministic-id.js";
describe("stable UUID seeds", () => {
  it.each([
    ["test", "9f86d081-884c-4d65-9a2f-eaa0c55ad015"],
    ["", "e3b0c442-98fc-4c14-9afb-f4c8996fb924"],
  ])("preserves established identity for seed %s", (seed, expected) => {
    expect(deterministicUuid(seed)).toBe(expected);
  });
  it("keeps scopes and Unicode seeds distinct while preserving replay", () => {
    expect(deterministicUuid("app-a:🍄")).toBe(deterministicUuid("app-a:🍄"));
    expect(deterministicUuid("app-a:🍄")).not.toBe(
      deterministicUuid("app-b:🍄"),
    );
  });
});
