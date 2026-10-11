import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  MastodonDispatchCheckpointSchema,
  MastodonInvocationSettlementSchema,
} from "../src/mastodon-dispatch.js";
const checkpoint = {
  id: randomUUID(),
  applicationId: randomUUID(),
  companyId: randomUUID(),
  actionId: randomUUID(),
  admissionId: randomUUID(),
  leaseId: randomUUID(),
  attempt: 1,
  dispatchSequence: 1,
  requestSha256: "a".repeat(64),
  recordedAt: "2026-10-11T12:00:00.000Z",
  startedId: randomUUID(),
  phase: "invocation_settled",
  invocationState: "settled",
  scope: "local_invocation_only",
  providerResultConfirmation: "unconfirmed",
  dispatchPermissionGranted: false,
  replayPermissionGranted: false,
};
describe("local invocation settlement contract", () => {
  it("is a distinct checkpoint, not a provider outcome", () => {
    expect(MastodonDispatchCheckpointSchema.parse(checkpoint)).toEqual(
      checkpoint,
    );
  });
  it.each([
    ["scope", "provider"],
    ["invocationState", "aborted"],
    ["providerResultConfirmation", "confirmed"],
    ["dispatchPermissionGranted", true],
    ["replayPermissionGranted", true],
    ["outcome", "response_recorded"],
    ["responseSha256", "b".repeat(64)],
    ["startedId", null],
  ])("refuses invented authority or provider fields %s", (key, value) => {
    expect(
      MastodonInvocationSettlementSchema.safeParse({
        ...checkpoint,
        [key]: value,
      }).success,
    ).toBe(false);
  });
});
