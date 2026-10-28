import { describe, expect, it } from "vitest";
import {
  ApplicationConfigurationSchema,
  PayloadOperatorCommandSchema,
  GrowthStageApprovalInputSchema,
} from "../src/index.js";
import { growthStageFixture } from "../../../test-support/growth-stage-fixture.js";

describe("pilot stage contracts", () => {
  it("defaults missing approval policy to required and accepts an explicit automatic policy", () => {
    const { configuration } = growthStageFixture();
    expect(configuration.growthMission?.requireStageApproval ?? true).toBe(
      true,
    );
    expect(
      ApplicationConfigurationSchema.parse({
        ...configuration,
        growthMission: { requireStageApproval: false },
      }).growthMission?.requireStageApproval,
    ).toBe(false);
    expect(() =>
      ApplicationConfigurationSchema.parse({
        ...configuration,
        growthMission: { requireStageApproval: "false" },
      }),
    ).toThrow();
  });
  it("accepts only an exact stage digest and stable operation identity, not caller-supplied listing bodies", () => {
    const { review } = growthStageFixture();
    const input = {
      stageSha256: review.stageSha256,
      requestId: crypto.randomUUID(),
    };
    expect(
      PayloadOperatorCommandSchema.parse({
        type: "growth_stage.approve",
        applicationId: review.applicationId,
        input,
      }),
    ).toMatchObject({ input });
    expect(() =>
      GrowthStageApprovalInputSchema.parse({
        ...input,
        stageSha256: "untrusted",
      }),
    ).toThrow();
    expect(() =>
      GrowthStageApprovalInputSchema.parse({
        ...input,
        proposal: review.proposal,
      }),
    ).toThrow();
  });
});
