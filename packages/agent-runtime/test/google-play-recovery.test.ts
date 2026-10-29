import { describe, it, expect, vi } from "vitest";
import { authorizeGooglePlayRecovery } from "../src/google-play-recovery.js";
import type { ExternalAction } from "@lantern/company-model";

describe("Google Play recovery operator utility", () => {
  const args = [
    "--application-id",
    "app",
    "--action-id",
    "action",
    "--request-sha256",
    "digest",
    "--expected-attempt",
    "1",
    "--request-id",
    "request",
    "--actor",
    "operator",
  ];
  it("requires explicit confirmation before any write", async () => {
    const actions = { authorizeGooglePlayRecovery: vi.fn() };
    const audit = vi.fn();
    await expect(
      authorizeGooglePlayRecovery({ actions, audit }, args),
    ).rejects.toThrow("explicit confirmation");
    expect(actions.authorizeGooglePlayRecovery).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
  it.each([
    "--application-id",
    "--action-id",
    "--request-sha256",
    "--expected-attempt",
    "--request-id",
    "--actor",
  ])("refuses missing %s before any write", async (flag) => {
    const incomplete = args.filter(
      (_, index) =>
        index !== args.indexOf(flag) && index !== args.indexOf(flag) + 1,
    );
    const actions = { authorizeGooglePlayRecovery: vi.fn() },
      audit = vi.fn();
    await expect(
      authorizeGooglePlayRecovery({ actions, audit }, [
        ...incomplete,
        "--confirm-recovery",
      ]),
    ).rejects.toThrow("requires explicit confirmation");
    expect(actions.authorizeGooglePlayRecovery).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
  it("relays exact immutable recovery inputs and audits the unknown historical outcome", async () => {
    const action = {
      id: "action",
      applicationId: "app",
      companyId: "company",
      requestSha256: "digest",
      status: "approved",
    } as ExternalAction;
    const actions = { authorizeGooglePlayRecovery: vi.fn(async () => action) };
    const audit = vi.fn();
    expect(
      await authorizeGooglePlayRecovery({ actions, audit }, [
        ...args,
        "--confirm-recovery",
      ]),
    ).toBe(action);
    expect(actions.authorizeGooglePlayRecovery).toHaveBeenCalledExactlyOnceWith(
      {
        applicationId: "app",
        actionId: "action",
        expectedRequestSha256: "digest",
        expectedAttempt: 1,
        requestId: "request",
        actor: { kind: "human", id: "operator" },
      },
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "external_action.recovery_authorized",
        metadata: {
          actionId: "action",
          requestSha256: "digest",
          previousOutcome: "unknown",
        },
      }),
    );
  });
  it("propagates refused recovery without a success audit", async () => {
    const audit = vi.fn();
    const error = new Error("stale approved request");
    const actions = {
      authorizeGooglePlayRecovery: vi.fn(async () => {
        throw error;
      }),
    };
    await expect(
      authorizeGooglePlayRecovery({ actions, audit }, [
        ...args,
        "--confirm-recovery",
      ]),
    ).rejects.toBe(error);
    expect(audit).not.toHaveBeenCalled();
  });
});
