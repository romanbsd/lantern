import { describe, expect, it } from "vitest";
import type { ApplicationContext, ApplicationId } from "@lantern/contracts";
import {
  assertApplicationScope,
  applicationScopedKey,
  ApplicationScopeError,
} from "../src/index.js";

const sporeApplicationId =
  "11111111-1111-4111-8111-111111111111" as ApplicationId;
const mycologistApplicationId =
  "22222222-2222-4222-8222-222222222222" as ApplicationId;
const context: ApplicationContext = {
  applicationId: sporeApplicationId,
  actorType: "operator",
  actorId: "operator@example.test",
  requestId: "33333333-3333-4333-8333-333333333333",
};

describe("application scope", () => {
  it("accepts any number of records from the active application", () => {
    expect(() =>
      assertApplicationScope(
        context,
        { applicationId: sporeApplicationId },
        { applicationId: sporeApplicationId },
      ),
    ).not.toThrow();
  });

  it("rejects a record from another application and identifies both applications", () => {
    expect(() =>
      assertApplicationScope(context, {
        applicationId: mycologistApplicationId,
      }),
    ).toThrowError(ApplicationScopeError);
    try {
      assertApplicationScope(context, {
        applicationId: mycologistApplicationId,
      });
    } catch (error) {
      expect(error).toMatchObject({
        expectedApplicationId: sporeApplicationId,
        actualApplicationId: mycologistApplicationId,
      });
    }
  });

  it("qualifies idempotency-like keys by application", () => {
    expect(applicationScopedKey(sporeApplicationId, "publish:asset-1")).toBe(
      `${sporeApplicationId}:publish:asset-1`,
    );
    expect(
      applicationScopedKey(mycologistApplicationId, "publish:asset-1"),
    ).not.toBe(applicationScopedKey(sporeApplicationId, "publish:asset-1"));
  });
});
