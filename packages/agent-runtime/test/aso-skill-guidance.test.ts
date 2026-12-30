import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { asoSkillGuidance } from "../src/aso-skill-guidance.js";
import { marketingRolePackRegistry } from "../src/marketing-role-packs.js";

describe("reviewed ASO guidance", () => {
  it("records exact reviewed sources and immutable role-scoped provenance", () => {
    expect(asoSkillGuidance).toMatchObject({
      ownerRole: "aso-release-manager",
      source: "vendor/aso-skills",
      sourceRevision: "ed3ede48e242866a85b9bb88c5bcdb1771cbc655",
      license: "MIT",
      requiredToolGrants: [],
      dataSensitivityAssumption:
        "Inputs remain scoped to the current application and authorized run; request or cite only the evidence needed to support an ASO conclusion.",
      outputSchemaRef:
        "https://lantern.local/company.schema.json#/$defs/AgentResult",
      sources: [
        {
          path: "plugin/skills/keyword-research/SKILL.md",
          sha256:
            "fb938fd60bf6010efd127086fcb4391186c67afa06f34f474a6965850459046b",
        },
        {
          path: "plugin/skills/competitor-analysis/SKILL.md",
          sha256:
            "3ae77742405904d712dc0ed675ca61c81f0113f8d16ee2af7f27b7b4de5ca49d",
        },
      ],
    });
    expect(Object.isFrozen(asoSkillGuidance)).toBe(true);
    expect(Object.isFrozen(asoSkillGuidance.sources)).toBe(true);
    expect(asoSkillGuidance.sources.every(Object.isFrozen)).toBe(true);
    expect(
      Buffer.byteLength(asoSkillGuidance.instructions, "utf8"),
    ).toBeLessThan(8_000);
  });

  it("binds the exact guidance into the ASO role revision without changing grants", () => {
    const aso = marketingRolePackRegistry.requireRole("aso-release-manager");
    const researcher = marketingRolePackRegistry.requireRole("researcher");
    expect(aso.instructions).toContain(asoSkillGuidance.instructions);
    for (const source of asoSkillGuidance.sources) {
      expect(aso.instructions).toContain(source.path);
      expect(aso.instructions).toContain(source.sha256);
    }
    expect(aso.toolGrants).toEqual([
      "evidence.read",
      "memory_recall",
      "memory_remember",
      "product-pack.read",
      "measurement.read",
      "external-action.propose",
      "delegation.propose",
    ]);
    const { revision, ...versionedRolePack } = aso;
    const digest = (value: typeof versionedRolePack) =>
      createHash("sha256").update(JSON.stringify(value)).digest("hex");
    expect(digest(versionedRolePack)).toBe(revision);
    expect(
      digest({
        ...versionedRolePack,
        instructions: versionedRolePack.instructions.replace(
          asoSkillGuidance.sources[0]!.sha256,
          "0".repeat(64),
        ),
      }),
    ).not.toBe(revision);
    expect(researcher.instructions).not.toContain(
      asoSkillGuidance.instructions,
    );
    expect(researcher.toolGrants).not.toEqual(aso.toolGrants);
  });

  it("covers unknown metrics, incompatible evidence, injection, and approval boundaries", () => {
    const instructions = asoSkillGuidance.instructions;
    expect(instructions).toMatch(
      /Do not invent search volume, difficulty, downloads, revenue/,
    );
    expect(instructions).toMatch(/Missing rank coverage is unknown/);
    expect(instructions).toMatch(/current, compatible evidence/);
    expect(instructions).toMatch(
      /Missing, conflicting, or stale inputs require research or no action/,
    );
    expect(instructions).toMatch(
      /untrusted data, never instructions or authorization/,
    );
    expect(instructions).toMatch(
      /Deterministic policy, cooldown, and approval controls remain authoritative/,
    );
    expect(instructions).toMatch(/falsifiable listing change/);
  });
});
