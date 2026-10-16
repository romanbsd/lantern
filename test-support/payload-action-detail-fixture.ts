import {
  parseCompanyDefinition,
  type ExternalAction,
} from "../packages/company-model/src/index.js";
import { canonicalSha256 } from "../packages/db/src/canonical-json.js";
import {
  PayloadActionDetailSchema,
  PayloadPublicationActionRequestSchema,
} from "../packages/contracts/src/publishing.js";

export function payloadActionDetailFixture() {
  const applicationId = "7abcdef1-abcd-4abc-8abc-abcdefabcdef";
  const actionId = "33333333-3333-4333-8333-333333333333";
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const request = PayloadPublicationActionRequestSchema.parse({
    applicationId,
    applicationSlug: "example",
    documentKey: "example-document",
    mutation: {
      assetId: actionId,
      locale: "en",
      expectedRemoteRevision: "revision-1",
      idempotencyKey: "receipt-inspection-0001",
      operation: "unpublish",
      reason: "Withdraw",
    },
    targetStatus: "draft",
    targetContentSha256: "b".repeat(64),
    canonicalUrl: "https://example.test/learn/one",
    previewDiff: [
      {
        type: "CHANGE",
        path: ["status"],
        oldValue: "published",
        value: "draft",
      },
    ],
  });
  const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
    id: actionId,
    applicationId,
    companyId,
    type: "external_action",
    schemaVersion: "1.0.0",
    traceId: actionId,
    causationId: null,
    correlationId: null,
    provenance: [],
    createdAt: "2026-10-15T00:00:00Z",
    createdBy: { kind: "service", id: "fixture" },
    runId: null,
    capability: "payload_content_publication",
    riskClass: 2,
    status: "reconciling",
    request,
    requestSha256: canonicalSha256(request),
    idempotencyKey: request.mutation.idempotencyKey,
    approvalId: actionId,
    providerReference: null,
  });
  const detail = PayloadActionDetailSchema.parse({
    applicationId,
    actionId,
    companyId,
    requestSha256: action.requestSha256,
    currentStatus: action.status,
    publicationRecorded: false,
    receipt: {
      evidenceId: "55555555-5555-4555-8555-555555555555",
      applicationId,
      actionId,
      companyId,
      requestSha256: action.requestSha256,
      operation: "unpublish",
      status: "draft",
      canonicalUrl: request.canonicalUrl,
      providerDocumentId: "page-1",
      remoteRevision: "revision-2",
      observedAt: "2026-10-15T01:00:00Z",
    },
  });
  return { action, request, detail };
}
