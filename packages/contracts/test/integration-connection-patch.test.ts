import { describe, expect, it } from "vitest";
import { IntegrationConnectionPatchSchema } from "../src/integrations.js";

describe("IntegrationConnectionPatchSchema", () => {
  it("allows manifest repair while keeping provider, scope, and enablement immutable", () => {
    expect(
      IntegrationConnectionPatchSchema.parse({
        manifestRevision: "public-forum-2026-11",
      }),
    ).toEqual({ manifestRevision: "public-forum-2026-11" });

    for (const forbidden of [
      { provider: "other-provider" },
      { scope: "portfolio" },
      { enabled: true },
    ]) {
      expect(
        IntegrationConnectionPatchSchema.safeParse({
          manifestRevision: "public-forum-2026-11",
          ...forbidden,
        }).success,
      ).toBe(false);
    }
  });
});
