import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import {
  ExternalActionAdmissionHistoryQuerySchema,
  ExternalActionAdmissionHistorySchema,
  parseExternalActionAdmissionHistory,
} from "../src/external-action-autonomy.js";
import { externalActionAdmissionHistoryFixture } from "../../../test-support/external-action-admission-fixture.js";

describe("Mastodon admission history contracts", () => {
  it("accepts a scoped bounded read, with current state distinct from historical refusal", () => {
    const h = externalActionAdmissionHistoryFixture();
    expect(
      parseExternalActionAdmissionHistory(
        h.applicationId,
        {
          limit: 1,
          decision: "refused",
          actionId: h.items[0]!.admission.actionId,
        },
        h,
      ),
    ).toEqual(h);
    expect(ExternalActionAdmissionHistoryQuerySchema.parse({})).toEqual({
      limit: 25,
    });
  });
  it.each([
    { limit: 0 },
    { limit: 101 },
    { limit: 1.2 },
    { cursor: "bad" },
    { decision: "deny" },
    { actionId: [randomUUID()] },
    { applicationId: randomUUID() },
    { dispatch: true },
  ])("rejects invalid query %j", (query) => {
    expect(
      ExternalActionAdmissionHistoryQuerySchema.safeParse(query).success,
    ).toBe(false);
  });
  it("rejects wrong scope, filter drift, overflow and replaying the cursor", () => {
    const h = externalActionAdmissionHistoryFixture();
    for (const [app, query] of [
      [randomUUID(), { limit: 1 }],
      [h.applicationId, { limit: 1, decision: "allowed" }],
      [h.applicationId, { limit: 1, actionId: randomUUID() }],
      [h.applicationId, { limit: 0 }],
      [h.applicationId, { limit: 1, cursor: h.items[0]!.admission.id }],
    ] as const)
      expect(() =>
        parseExternalActionAdmissionHistory(app, query, h),
      ).toThrow();
  });
  it("rejects duplicates, foreign current identity, hidden fields and permission escalation", () => {
    const h = externalActionAdmissionHistoryFixture();
    const i = h.items[0]!;
    for (const raw of [
      { ...h, dispatchPermissionGranted: true },
      { ...h, items: [i, i] },
      { ...h, nextCursor: randomUUID() },
      {
        ...h,
        items: [
          {
            ...i,
            currentAction: { ...i.currentAction, companyId: randomUUID() },
          },
        ],
      },
      {
        ...h,
        items: [
          {
            ...i,
            currentAction: {
              ...i.currentAction,
              response: { private: "secret" },
            },
          },
        ],
      },
      {
        ...h,
        items: [
          {
            ...i,
            admission: { ...i.admission, verifiedSecretRef: "TOKEN_REF" },
          },
        ],
      },
    ])
      expect(ExternalActionAdmissionHistorySchema.safeParse(raw).success).toBe(
        false,
      );
  });
});
