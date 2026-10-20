import { describe, expect, it } from "vitest";
import { supportAcknowledgementFixtureInboxId } from "./support-acknowledgement-fixture.js";

describe("acknowledgement fixture inbox identity", () => {
  it("keeps distinct suffixes that share the old12-bit prefix distinct", () => {
    expect(supportAcknowledgementFixtureInboxId("abc000000001")).toBe(
      "188841122070629",
    );
    expect(supportAcknowledgementFixtureInboxId("abc000000002")).toBe(
      "188841122070630",
    );
  });

  it("produces positive safe numeric provider IDs across the48-bit range", () => {
    expect(supportAcknowledgementFixtureInboxId("000000000000")).toBe("100");
    const largest = supportAcknowledgementFixtureInboxId("ffffffffffff");
    expect(largest).toBe("281474976710755");
    expect(Number.isSafeInteger(Number(largest))).toBe(true);
  });
});
