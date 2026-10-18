import { describe, expect, it } from "vitest";
import { customerVoiceCheckpointStream } from "../src/customer-voice-checkpoint.js";

describe("customer voice checkpoint identity", () => {
  it("is stable, account-specific and does not expose account identifiers", () => {
    const stream = "customer_voice.app_review.connection";
    const key = customerVoiceCheckpointStream(stream, "applications/first");
    expect(key).toMatch(
      /^customer_voice\.app_review\.connection\.account-[a-f0-9]{64}$/,
    );
    expect(key).toBe(
      customerVoiceCheckpointStream(stream, "applications/first"),
    );
    expect(key).not.toBe(
      customerVoiceCheckpointStream(stream, "applications/second"),
    );
    expect(key).not.toContain("applications/first");
  });
  it.each([
    ["", "account"],
    ["stream", ""],
  ])("rejects missing scope", (stream, account) => {
    expect(() => customerVoiceCheckpointStream(stream, account)).toThrow(
      "scope is required",
    );
  });
});
