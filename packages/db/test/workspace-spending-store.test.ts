import {
  WorkspaceSpendingCheckSchema,
  WorkspaceSpendingControlInputSchema,
} from "@lantern/contracts";
import {
  assertWorkspaceSpendingAllowed,
  WorkspaceSpendingAdmissionError,
} from "../src/workspace-spending-store.js";
import { describe, expect, it } from "vitest";

const allowedCheck = {
  version: 1 as const,
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  managed: true,
  period: "2026-10",
  controlRevision: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  monthlyLimitMicros: "1000",
  committedMicros: "1000",
  allowed: true,
  reason: "within_limit" as const,
};

describe("workspace spending contracts", () => {
  it("accepts canonical nonnegative bigint amounts and rejects overflow or noncanonical strings", () => {
    expect(
      WorkspaceSpendingCheckSchema.parse(allowedCheck).committedMicros,
    ).toBe("1000");
    expect(() =>
      WorkspaceSpendingCheckSchema.parse({
        ...allowedCheck,
        committedMicros: "01",
      }),
    ).toThrow();
    expect(() =>
      WorkspaceSpendingControlInputSchema.parse({
        companyId: allowedCheck.companyId,
        monthlyLimitMicros: "9223372036854775808",
        active: true,
        reason: "operator.update",
      }),
    ).toThrow();
  });

  it("keeps denial checks typed when callers assert admission", () => {
    const denied = WorkspaceSpendingCheckSchema.parse({
      ...allowedCheck,
      allowed: false,
      reason: "limit_exceeded",
    });
    expect(() => assertWorkspaceSpendingAllowed(denied)).toThrow(
      WorkspaceSpendingAdmissionError,
    );
    try {
      assertWorkspaceSpendingAllowed(denied);
    } catch (error) {
      expect(error).toBeInstanceOf(WorkspaceSpendingAdmissionError);
      expect((error as WorkspaceSpendingAdmissionError).check.reason).toBe(
        "limit_exceeded",
      );
    }
  });
});
