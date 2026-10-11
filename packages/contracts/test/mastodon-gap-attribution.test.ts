import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MastodonRecoveryAttributionInputSchema,
  MastodonRecoveryAttributionReceiptSchema,
} from "../src/index.js";
const input = {
  requestId: randomUUID(),
  actionId: randomUUID(),
  observationId: randomUUID(),
  expectedObservationSha256: "a".repeat(64),
  reason: "Reviewed candidate",
  attributionAcknowledged: true,
};
const receipt = {
  applicationId: randomUUID(),
  evidenceId: randomUUID(),
  actorId: "operator",
  input,
  recordedAt: "2026-10-11T12:00:00.000Z",
  judgment: "operator_attributed_candidate",
  actionMaterialized: false,
  dispatchPermissionGranted: false,
  replayPermissionGranted: false,
};
describe("diagnostic gap attribution", () => {
  it("preserves legacy receipt shape without injecting gap provenance", () => {
    expect(MastodonRecoveryAttributionReceiptSchema.parse(receipt)).toEqual(
      receipt,
    );
  });
  it("requires explicit matching local-gap provenance with no provider result", () => {
    const dispatchGapId = randomUUID();
    const bound = {
      ...receipt,
      input: { ...input, dispatchGapId },
      gapProvenance: {
        kind: "local_dispatch_gap",
        dispatchGapId,
        providerResultId: null,
      },
    };
    expect(MastodonRecoveryAttributionReceiptSchema.parse(bound)).toEqual(
      bound,
    );
    for (const invalid of [
      { ...bound, gapProvenance: undefined },
      { ...bound, input },
      {
        ...bound,
        gapProvenance: { ...bound.gapProvenance, dispatchGapId: randomUUID() },
      },
      {
        ...bound,
        gapProvenance: {
          ...bound.gapProvenance,
          providerResultId: randomUUID(),
        },
      },
      { ...bound, actionMaterialized: true },
      { ...bound, replayPermissionGranted: true },
    ])
      expect(
        MastodonRecoveryAttributionReceiptSchema.safeParse(invalid).success,
      ).toBe(false);
    expect(
      MastodonRecoveryAttributionInputSchema.safeParse({
        ...input,
        dispatchGapId: null,
      }).success,
    ).toBe(false);
  });
});
