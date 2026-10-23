import { describe, expect, it } from "vitest";
import {
  IntegrationConnectionInputSchema,
  IntegrationConnectionPatchSchema,
} from "../src/integrations.js";

const input = {
  scope: "application",
  provider: "app-market-mcp",
  displayName: "Public market",
  capabilities: ["market.research"],
  secretRef: null,
  grantedScopes: [],
  accountIdentity: "apple-public-market",
  manifestRevision: "v1",
};

describe("integration preparation contract", () => {
  it("accepts omitted, disabled and explicitly enabled creation without inventing credentials", () => {
    expect(
      IntegrationConnectionInputSchema.parse(input).enabled,
    ).toBeUndefined();
    for (const enabled of [false, true]) {
      expect(
        IntegrationConnectionInputSchema.parse({ ...input, enabled }),
      ).toMatchObject({
        enabled,
        secretRef: null,
        scope: "application",
      });
    }
  });

  it("refuses non-boolean creation and enablement through the generic patch", () => {
    expect(
      IntegrationConnectionInputSchema.safeParse({ ...input, enabled: "true" })
        .success,
    ).toBe(false);
    expect(
      IntegrationConnectionPatchSchema.safeParse({
        displayName: "Rename",
        enabled: true,
      }).success,
    ).toBe(false);
  });
});
