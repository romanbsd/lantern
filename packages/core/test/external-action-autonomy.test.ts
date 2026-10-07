import { describe, expect, it } from "vitest";
import { mastodonConnectionAuthorized } from "../src/external-action-autonomy.js";
describe("shared Mastodon connection authority", () => {
  const connection = {
    companyId: "company",
    applicationId: "app",
    scope: "application",
    provider: "mastodon",
    enabled: true,
    healthStatus: "healthy",
    manifestRevision: "mastodon@1.0.0",
    accountIdentity: "mastodon://example.com/accounts/42",
    secretRef: "MASTODON_TOKEN_REF",
    capabilities: ["social.publication.publish.mastodon"],
    grantedScopes: ["read:accounts", "read:statuses", "write:statuses"],
  };
  const authorized = (
    c: typeof connection | null | undefined,
    ref: string | null = connection.secretRef,
  ) =>
    mastodonConnectionAuthorized(
      "app",
      "company",
      connection.accountIdentity,
      c,
      ref,
    );
  it("accepts exact scoped, healthy, granted and credential-bound authority", () => {
    expect(authorized(connection)).toBe(true);
    expect(authorized(null)).toBe(false);
    expect(authorized(undefined)).toBe(false);
    expect(authorized(connection, "ROTATED_REFERENCE")).toBe(false);
    expect(authorized(connection, null)).toBe(false);
  });
  it.each([
    { companyId: "foreign-company" },
    { applicationId: "foreign-app" },
    { scope: "portfolio" },
    { provider: "other-provider" },
    { enabled: false },
    { healthStatus: "checking" },
    { manifestRevision: "mastodon@unreviewed" },
    { accountIdentity: "mastodon://example.com/accounts/99" },
    { secretRef: "" },
    { capabilities: [] },
    { grantedScopes: ["read:accounts", "read:statuses"] },
    { capabilities: "social.publication.publish.mastodon" },
    { grantedScopes: "read:accounts read:statuses write:statuses" },
    { capabilities: ["social.publication.publish.mastodon", 42] },
    { grantedScopes: ["read:accounts", "read:statuses", "write:statuses", {}] },
  ])("refuses mismatched or malformed authority %j", (change) => {
    expect(authorized({ ...connection, ...change } as typeof connection)).toBe(
      false,
    );
  });
});
