import { describe, expect, it } from "vitest";
import {
  RecallBodySchema,
  RememberBodySchema,
} from "../src/memory-tool-contract.js";

describe("memory tool contract", () => {
  it("accepts a recall by text or fromIds and rejects an empty body", () => {
    expect(
      RecallBodySchema.parse({ text: "why did activation drop?" }),
    ).toEqual({ text: "why did activation drop?" });
    expect(
      RecallBodySchema.parse({
        fromIds: ["66666666-6666-4666-8666-666666666666"],
      }),
    ).toEqual({ fromIds: ["66666666-6666-4666-8666-666666666666"] });
    expect(() => RecallBodySchema.parse({})).toThrow();
  });

  it("parses a remember body and rejects invalid memory classes", () => {
    expect(
      RememberBodySchema.parse({
        content: "Activation dropped after the longer onboarding.",
        memoryClass: "semantic",
        confidence: 0.8,
        evidenceIds: ["33333333-3333-4333-8333-333333333333"],
      }),
    ).toMatchObject({ memoryClass: "semantic" });
    expect(() =>
      RememberBodySchema.parse({
        content: "note",
        memoryClass: "opinion",
        confidence: 0.8,
        evidenceIds: [],
      }),
    ).toThrow();
  });
});
