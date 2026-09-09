import { describe, expect, it } from "vitest";
import {
  AsoConnectInspectionInputSchema,
  AsoConnectPublicationProposalInputSchema,
  PayloadOperatorCommandSchema,
  asoConnectAccountIdentity,
} from "../src/index.js";

describe("ASO Connect contracts", () => {
  it("accepts proposal validation and credentialed metadata read operations", () => {
    const common = {
      connectionId: "11111111-1111-4111-8111-111111111111",
      idempotencyKey: "aso-connect-request-1234",
    };
    expect(
      AsoConnectInspectionInputSchema.parse({
        ...common,
        operation: {
          kind: "validate_proposal",
          proposalId: "22222222-2222-4222-8222-222222222222",
        },
      }).freshnessDays,
    ).toBe(30);
    expect(
      AsoConnectInspectionInputSchema.parse({
        ...common,
        operation: { kind: "current_metadata", locale: "en-US" },
      }).operation.kind,
    ).toBe("current_metadata");
  });

  it("is available through the operator command boundary", () => {
    expect(
      PayloadOperatorCommandSchema.parse({
        type: "aso_connect_inspection.queue",
        applicationId: "33333333-3333-4333-8333-333333333333",
        input: {
          connectionId: "11111111-1111-4111-8111-111111111111",
          idempotencyKey: "aso-connect-request-1234",
          operation: { kind: "current_metadata", locale: "en-US" },
        },
      }),
    ).toMatchObject({ type: "aso_connect_inspection.queue" });
    expect(
      PayloadOperatorCommandSchema.parse({
        type: "aso_connect_publication.propose",
        applicationId: "33333333-3333-4333-8333-333333333333",
        input: {
          connectionId: "11111111-1111-4111-8111-111111111111",
          proposalId: "22222222-2222-4222-8222-222222222222",
          requestId: "aso-connect-publication-1234",
        },
      }),
    ).toMatchObject({ type: "aso_connect_publication.propose" });
    expect(
      AsoConnectPublicationProposalInputSchema.parse({
        connectionId: "11111111-1111-4111-8111-111111111111",
        proposalId: "22222222-2222-4222-8222-222222222222",
        requestId: "aso-connect-publication-1234",
      }).requestId,
    ).toBe("aso-connect-publication-1234");
  });

  it("uses a scoped bundle identity and rejects unversioned input", () => {
    expect(asoConnectAccountIdentity("com.example.spore")).toBe(
      "bundleIds/com.example.spore",
    );
    expect(() =>
      AsoConnectInspectionInputSchema.parse({
        connectionId: "11111111-1111-4111-8111-111111111111",
        idempotencyKey: "aso-connect-request-1234",
        operation: {
          kind: "current_metadata",
          locale: "en-US",
          tool: "asc_update_version_localization",
        },
      }),
    ).toThrow();
  });
});
