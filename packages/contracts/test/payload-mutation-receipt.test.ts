import { describe, expect, it } from "vitest";
import {
  PayloadMutationReceiptSchema,
  PayloadActionDetailSchema,
} from "../src/publishing.js";
import companySchema from "../../company-model/schemas/company.schema.json" with { type: "json" };
const receipt = {
  evidenceId: "11111111-1111-4111-8111-111111111111",
  applicationId: "22222222-2222-4222-8222-222222222222",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  actionId: "33333333-3333-4333-8333-333333333333",
  requestSha256: "a".repeat(64),
  operation: "unpublish",
  canonicalUrl: "https://app.example/learn/growing",
  providerDocumentId: "page-1",
  remoteRevision: "revision-2",
  status: "draft",
  observedAt: "2026-10-14T15:00:00Z",
};
describe("Payload mutation receipt contract", () => {
  it("keeps the closed projection status set aligned with the canonical company schema", () => {
    expect(PayloadActionDetailSchema.shape.currentStatus.options).toEqual(
      companySchema.$defs.ExternalAction.allOf[1]?.properties?.status.enum,
    );
  });
  it("accepts confirmed metadata without delivery or authority fields", () => {
    expect(PayloadMutationReceiptSchema.parse(receipt)).toEqual(receipt);
  });
  it("shares the 500-character provider bounds with other Payload contracts", () => {
    expect(
      PayloadMutationReceiptSchema.safeParse({
        ...receipt,
        providerDocumentId: "x".repeat(500),
        remoteRevision: "x".repeat(500),
      }).success,
    ).toBe(true);
    expect(
      PayloadMutationReceiptSchema.safeParse({
        ...receipt,
        providerDocumentId: "x".repeat(501),
      }).success,
    ).toBe(false);
    expect(
      PayloadMutationReceiptSchema.safeParse({
        ...receipt,
        remoteRevision: "x".repeat(501),
      }).success,
    ).toBe(false);
  });
  it.each([
    { status: "succeeded" },
    { status: "published" },
    { operation: "publish" },
    { canonicalUrl: "https://user:password@app.example/learn/growing" },
    { canonicalUrl: "file:///secret" },
    { requestSha256: "invalid" },
    { applicationId: "" },
    { observedAt: "unknown" },
    { approved: true },
    { providerDocumentId: "" },
  ])("refuses inconsistent, credentialed or fabricated fields %j", (patch) => {
    expect(
      PayloadMutationReceiptSchema.safeParse({ ...receipt, ...patch }).success,
    ).toBe(false);
  });
});
