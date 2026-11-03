import { describe, expect, it } from "vitest";
import { GrowthMissionRequestSchema } from "../src/growth-mission.js";

const request = {
  key: "analytics_access",
  action: "setup",
  question: "Connect this app's analytics",
  reason: "Missing credential",
};
describe("canonical mission attention classification", () => {
  it.each([
    ["analytics_access", "user_input"],
    ["verified_claims", "user_input"],
    ["measurement_baseline", "user_input"],
    ["measurement_reporting", "awaiting_data"],
    ["stage_failure", "system_failure"],
    ["experiment_approval", "approval_required"],
    ["external_reads", "safety_pause"],
  ])("normalizes legacy %s as %s", (key, kind) => {
    expect(GrowthMissionRequestSchema.parse({ ...request, key }).kind).toBe(
      kind,
    );
  });
  it("retains an explicit awaiting-data classification instead of asking for setup", () => {
    expect(
      GrowthMissionRequestSchema.parse({
        ...request,
        key: "measurement_baseline",
        kind: "awaiting_data",
      }).kind,
    ).toBe("awaiting_data");
  });
  it("rejects unsupported classifications rather than treating them as a user request", () => {
    expect(
      GrowthMissionRequestSchema.safeParse({
        ...request,
        kind: "please_retry_everything",
      }).success,
    ).toBe(false);
  });
  it.each(["stage_failure", "experiment_approval", "external_reads"])(
    "refuses relabeling %s as ordinary user input",
    (key) => {
      expect(
        GrowthMissionRequestSchema.safeParse({
          ...request,
          key,
          kind: "user_input",
        }).success,
      ).toBe(false);
    },
  );
  it.each(["user_input", "approval_required", "safety_pause"])(
    "refuses reporting request kind %s",
    (kind) => {
      expect(
        GrowthMissionRequestSchema.safeParse({
          ...request,
          key: "measurement_reporting",
          kind,
        }).success,
      ).toBe(false);
    },
  );
});
