import { describe, expect, it } from "vitest";
import { PayloadOperatorCommandSchema } from "../src/operator.js";
const applicationId = "11111111-1111-4111-8111-111111111111";
const requestId = "22222222-2222-4222-8222-222222222222";
const base = {
  connectionId: requestId,
  stream: "traffic",
  metrics: ["sessions"],
  identityCoverage: 0.5,
  attributionConfidence: 0.5,
  consentCaveat: "consented",
  coverageCaveat: "incomplete",
};
describe("measurement queue logical identity", () => {
  it("requires a logical Apple request UUID outside provider input", () => {
    const command = {
      type: "apple_store_listing_collection.queue",
      applicationId,
      input: {
        connectionId: requestId,
        expectedAccountIdentity: "apps/123456789",
        platform: "IOS",
      },
    };
    expect(PayloadOperatorCommandSchema.safeParse(command).success).toBe(false);
    expect(
      PayloadOperatorCommandSchema.safeParse({ ...command, requestId: "bad" })
        .success,
    ).toBe(false);
    const parsed = PayloadOperatorCommandSchema.parse({
      ...command,
      requestId,
    });
    expect(parsed).toMatchObject({
      requestId,
      applicationId,
      type: command.type,
    });
    expect("input" in parsed ? parsed.input : null).not.toHaveProperty(
      "requestId",
    );
  });
  it.each(["ga4_collection.queue", "search_console_collection.queue"] as const)(
    "requires an explicit UUID for %s",
    (type) => {
      const input =
        type === "ga4_collection.queue"
          ? base
          : {
              connectionId: requestId,
              stream: "pages",
              metrics: ["clicks"],
              coverageConfidence: 0.5,
              attributionConfidence: 0.5,
              privacyCaveat: "aggregate",
              coverageCaveat: "top rows",
              expectedSiteUrl: "https://example.test/",
            };
      const command = { type, applicationId, input };
      expect(PayloadOperatorCommandSchema.safeParse(command).success).toBe(
        false,
      );
      expect(
        PayloadOperatorCommandSchema.safeParse({ ...command, requestId: "bad" })
          .success,
      ).toBe(false);
      const parsed = PayloadOperatorCommandSchema.parse({
        ...command,
        requestId,
      });
      expect(parsed).toMatchObject({ requestId, applicationId, type });
      expect("input" in parsed ? parsed.input : null).not.toHaveProperty(
        "requestId",
      );
    },
  );
});
