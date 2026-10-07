import { describe, expect, it } from "vitest";
import {
  AutonomyEvidenceSnapshotSchema,
  CapabilityActionPreviewSchema,
} from "../src/capability-autonomy.js";

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const preview = {
  capability: "social.publish",
  actionType: "post",
  impactClass: "external_mutation",
  riskClass: 1,
  reversible: true,
  audienceClass: "internal",
  evidence: [{ id }],
};
const snapshot = {
  source: "canonical_public_evidence",
  available: true,
  applicationId: "11111111-1111-4111-8111-111111111111",
  capability: "social.publish",
  actionType: "post",
  asOf: "2026-06-01T12:00:00.000Z",
  dispatchPermissionGranted: false,
  unavailableIds: [],
  references: [
    {
      id,
      observedAt: "2026-06-01T11:30:00.000Z",
      expiresAt: null,
      contentSha256: "a".repeat(64),
    },
  ],
};
describe("canonical autonomy evidence contracts", () => {
  it("normalizes case and sorts UUID-only requests without accepting caller timestamps", () => {
    expect(
      CapabilityActionPreviewSchema.parse({
        ...preview,
        evidence: [{ id: other }, { id: id.toUpperCase() }],
      }).evidence,
    ).toEqual([{ id }, { id: other }]);
    for (const evidence of [
      [{ id, observedAt: snapshot.asOf }],
      [{ id: "free-text" }],
      [{ id }, { id: id.toUpperCase() }],
      Array.from({ length: 201 }, () => ({ id })),
    ])
      expect(
        CapabilityActionPreviewSchema.safeParse({ ...preview, evidence })
          .success,
      ).toBe(false);
  });
  it("rejects impossible, duplicate, private-content and authority-granting snapshots", () => {
    expect(AutonomyEvidenceSnapshotSchema.safeParse(snapshot).success).toBe(
      true,
    );
    for (const overrides of [
      { available: false },
      { unavailableIds: [id] },
      { dispatchPermissionGranted: true },
      { content: "raw source" },
      {
        references: [
          { ...snapshot.references[0], observedAt: "2026-06-01T12:00:01.000Z" },
        ],
      },
      { references: [{ ...snapshot.references[0], expiresAt: snapshot.asOf }] },
      { references: [{ ...snapshot.references[0], contentSha256: "invalid" }] },
    ])
      expect(
        AutonomyEvidenceSnapshotSchema.safeParse({ ...snapshot, ...overrides })
          .success,
      ).toBe(false);
  });
  it("normalizes snapshot UUIDs before checking uniqueness across resolved and unavailable references", () => {
    expect(
      AutonomyEvidenceSnapshotSchema.parse({
        ...snapshot,
        references: [{ ...snapshot.references[0], id: id.toUpperCase() }],
        unavailableIds: [other.toUpperCase()],
      }),
    ).toMatchObject({ references: [{ id }], unavailableIds: [other] });
    expect(
      AutonomyEvidenceSnapshotSchema.safeParse({
        ...snapshot,
        unavailableIds: [id.toUpperCase()],
      }).success,
    ).toBe(false);
  });
});
