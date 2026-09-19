import { describe, expect, it } from "vitest";

import {
  validateLinkInput,
  validateMetadata,
  validateRecallInput,
} from "../../src/engine/validate.js";
import { MnemonValidationError } from "../../src/errors.js";

describe("Mnemon input validation", () => {
  it("treats null metadata as empty", () => {
    expect(validateMetadata(null)).toEqual({});
  });

  it("rejects invalid excerpt length even when brief output is disabled", () => {
    expect(() =>
      validateRecallInput({ query: "why", brief: false, excerptChars: -1 }, 8),
    ).toThrow(MnemonValidationError);
  });

  it("rejects self-links regardless of UUID case", () => {
    expect(() =>
      validateLinkInput({
        sourceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        targetId: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
        edgeType: "semantic",
      }),
    ).toThrow(MnemonValidationError);
  });
});
