import { beforeEach, describe, expect, it, vi } from "vitest";

const instructionCapture = vi.hoisted(() => ({
  args: undefined as { content: string } | undefined,
}));

vi.mock("eve/instructions", () => ({
  defineInstructions: (args: { content: string }) => {
    instructionCapture.args = args;
    return args;
  },
}));

import { instructionsForMarketingRole } from "../lib/role-agent.js";
import {
  asoSkillGuidance,
  marketingRolePackRegistry,
} from "@lantern/agent-runtime/marketing-role-packs";

describe("Eve marketing role instruction delivery", () => {
  beforeEach(() => {
    instructionCapture.args = undefined;
  });

  it("delivers reviewed guidance through the actual ASO instruction factory", () => {
    const result = instructionsForMarketingRole("aso-release-manager");
    const content = instructionCapture.args?.content;
    expect(content).toContain(asoSkillGuidance.instructions);
    for (const source of asoSkillGuidance.sources) {
      expect(content).toContain(source.path);
      expect(content).toContain(source.sha256);
    }
    expect(content).toContain(
      `Your immutable role revision is ${marketingRolePackRegistry.requireRole("aso-release-manager").revision}.`,
    );
    expect(Buffer.byteLength(content ?? "", "utf8")).toBeLessThan(8_000);
    expect(result).toEqual({ content });
  });

  it("does not deliver ASO guidance to another role", () => {
    instructionsForMarketingRole("researcher");
    expect(instructionCapture.args?.content).not.toContain(
      asoSkillGuidance.instructions,
    );
  });
});
