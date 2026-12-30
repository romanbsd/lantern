import { describe, expect, it, vi } from "vitest";
import { PayloadOperatorCommandSchema } from "@lantern/contracts";
import {
  OperatorCommandService,
  type OperatorCommandServices,
} from "../src/operator-command-service.js";
import { growthStageFixture } from "../../../test-support/growth-stage-fixture.js";

describe("pilot stage command relay", () => {
  it("routes the authenticated actor and reviewed digest to exactly one domain service", async () => {
    const { review } = growthStageFixture();
    const approve = vi
      .fn()
      .mockResolvedValue({ actionId: crypto.randomUUID() });
    const service = new OperatorCommandService({
      growthStages: { approve },
    } as unknown as OperatorCommandServices);
    const command = PayloadOperatorCommandSchema.parse({
      type: "growth_stage.approve",
      applicationId: review.applicationId,
      input: {
        stageSha256: review.stageSha256,
        requestId: crypto.randomUUID(),
      },
    });
    if (command.type !== "growth_stage.approve")
      throw new Error("Unexpected command");
    await service.execute(command, "staff-operator");
    expect(approve).toHaveBeenCalledExactlyOnceWith(
      review.applicationId,
      command.input,
      { kind: "human", id: "staff-operator" },
    );
  });
  it("fails closed when stage handling is not configured", async () => {
    const { review } = growthStageFixture();
    const service = new OperatorCommandService({} as OperatorCommandServices);
    const command = PayloadOperatorCommandSchema.parse({
      type: "growth_stage.approve",
      applicationId: review.applicationId,
      input: {
        stageSha256: review.stageSha256,
        requestId: crypto.randomUUID(),
      },
    });
    await expect(service.execute(command, "operator")).rejects.toThrow(
      "not configured",
    );
  });
});
