import { randomUUID } from "node:crypto";
import diff from "microdiff";
import type { ExternalAction } from "@lantern/company-model";
import {
  PayloadPublicationActionRequestSchema,
  PayloadPublicationMutationInputSchema,
  type PayloadContentDraft,
  type PayloadDraftDiffEntry,
  type PayloadPublicationActionRequest,
  type PayloadPublicationMutationInput,
  type PayloadPublicationRecord,
  type PayloadMutationReceipt,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/db";

export const payloadPublicationCapability = "payload_content_publication";

export type PayloadPublicationContext = {
  draft: PayloadContentDraft;
  currentStatus: "draft" | "published";
  publishingEnabled: boolean;
  assetStatus: string;
  variant: {
    id: string;
    status: "draft" | "reviewed" | "stale";
    sourceContentSha256: string;
    currentSourceContentSha256: string;
    payloadContentSha256: string;
  } | null;
};

export interface PayloadPublicationRepository {
  recordMutationReceipt(
    input: RecordPayloadMutationInput,
  ): Promise<PayloadMutationReceipt>;
  getMutationReceipt(
    applicationId: string,
    actionId: string,
  ): Promise<PayloadMutationReceipt | null>;
  context(
    applicationId: string,
    assetId: string,
    locale: string,
  ): Promise<PayloadPublicationContext | null>;
  getByAction(
    applicationId: string,
    actionId: string,
  ): Promise<PayloadPublicationRecord | null>;
  validateCompensation(
    applicationId: string,
    actionId: string,
  ): Promise<boolean>;
  record(
    input: RecordPayloadPublicationInput,
  ): Promise<PayloadPublicationRecord>;
  list(applicationId: string): Promise<readonly PayloadPublicationRecord[]>;
}

export type RecordPayloadPublicationInput = {
  action: ExternalAction;
  request: PayloadPublicationActionRequest;
  providerDocumentId: string;
  remoteRevision: string;
  status: "draft" | "published";
  observedAt: string;
  delivery: unknown;
  pageSpeed: unknown;
  pageSpeedStatus: "recorded" | "not_configured" | "not_applicable";
};
export type RecordPayloadMutationInput = Pick<
  RecordPayloadPublicationInput,
  | "action"
  | "request"
  | "providerDocumentId"
  | "remoteRevision"
  | "status"
  | "observedAt"
>;

export interface PayloadPublicationActionStore {
  propose(
    action: ExternalAction,
    notBefore?: string | null,
  ): Promise<ExternalAction>;
}

export class PayloadPublicationStateError extends Error {
  override readonly name = "PayloadPublicationStateError";
}

export function buildPayloadPublicationActionRequest(input: {
  applicationId: string;
  applicationSlug: string;
  mutation: PayloadPublicationMutationInput;
  context: PayloadPublicationContext;
  publicBaseUrl: string;
}): PayloadPublicationActionRequest {
  const mutation = PayloadPublicationMutationInputSchema.parse(input.mutation);
  const context = input.context;
  if (
    context.draft.applicationId !== input.applicationId ||
    context.draft.assetId !== mutation.assetId ||
    context.draft.locale !== mutation.locale
  ) {
    throw new PayloadPublicationStateError(
      "Payload publication scope does not match the content draft",
    );
  }
  if (!context.publishingEnabled) {
    throw new PayloadPublicationStateError(
      "Publishing is disabled for this application",
    );
  }
  if (context.draft.status !== "draft") {
    throw new PayloadPublicationStateError(
      "An active Payload draft is required",
    );
  }
  if (context.draft.remoteRevision !== mutation.expectedRemoteRevision) {
    throw new PayloadPublicationStateError(
      "Payload publication remote revision is stale",
    );
  }
  if (
    (mutation.operation === "publish" || mutation.operation === "restore") &&
    !["approved", "published"].includes(context.assetStatus)
  ) {
    throw new PayloadPublicationStateError(
      "Only an approved asset can be published",
    );
  }
  assertLocalizedVariantPublishable(context, mutation.operation);
  const targetStatus =
    mutation.operation === "unpublish" ? "draft" : "published";
  if (context.currentStatus === targetStatus) {
    throw new PayloadPublicationStateError(
      `Payload content is already ${targetStatus}`,
    );
  }
  const baseUrl = new URL(input.publicBaseUrl);
  if (!["http:", "https:"].includes(baseUrl.protocol)) {
    throw new PayloadPublicationStateError(
      "Payload public URL must use HTTP or HTTPS",
    );
  }
  const canonicalUrl = new URL(
    `/learn/${encodeURIComponent(context.draft.content.slug)}`,
    baseUrl,
  ).toString();
  const before = { status: context.currentStatus };
  const after = {
    status: targetStatus,
    scheduledFor: mutation.scheduledFor,
    compensatesActionId: mutation.compensatesActionId,
    ...(mutation.operation === "publish" ? {} : { reason: mutation.reason }),
  };
  return PayloadPublicationActionRequestSchema.parse({
    applicationId: input.applicationId,
    applicationSlug: input.applicationSlug,
    documentKey: context.draft.documentKey,
    mutation,
    targetStatus,
    targetContentSha256: context.draft.contentSha256,
    canonicalUrl,
    previewDiff: diff(before, after).map(toDiffEntry),
    ...(context.variant ? { variantId: context.variant.id } : {}),
  });
}

export function assertLocalizedVariantPublishable(
  context: PayloadPublicationContext,
  operation: PayloadPublicationMutationInput["operation"],
): void {
  if (!context.variant || operation === "unpublish") return;
  if (
    context.variant.status !== "reviewed" ||
    context.variant.sourceContentSha256 !==
      context.variant.currentSourceContentSha256
  ) {
    throw new PayloadPublicationStateError(
      "Localized content must be reviewed against the current source revision",
    );
  }
  if (context.variant.payloadContentSha256 !== context.draft.contentSha256) {
    throw new PayloadPublicationStateError(
      "Payload draft content does not match the reviewed localized variant",
    );
  }
}

export class PayloadPublicationService {
  constructor(
    private readonly repository: PayloadPublicationRepository,
    private readonly actions: PayloadPublicationActionStore,
    private readonly publicBaseUrl: string,
  ) {}

  list(applicationId: string): Promise<readonly PayloadPublicationRecord[]> {
    return this.repository.list(applicationId);
  }

  async propose(input: {
    companyId: string;
    applicationId: string;
    applicationSlug: string;
    mutation: PayloadPublicationMutationInput;
    actorId: string;
  }): Promise<ExternalAction> {
    const mutation = PayloadPublicationMutationInputSchema.parse(
      input.mutation,
    );
    const context = await this.repository.context(
      input.applicationId,
      mutation.assetId,
      mutation.locale,
    );
    if (!context) {
      throw new PayloadPublicationStateError(
        "Payload content draft was not found in the requested application",
      );
    }
    if (
      mutation.compensatesActionId &&
      !(await this.repository.validateCompensation(
        input.applicationId,
        mutation.compensatesActionId,
      ))
    ) {
      throw new PayloadPublicationStateError(
        "Compensated publication action was not found in this application",
      );
    }
    const request = buildPayloadPublicationActionRequest({
      applicationId: input.applicationId,
      applicationSlug: input.applicationSlug,
      mutation,
      context,
      publicBaseUrl: this.publicBaseUrl,
    });
    const requestSha256 = canonicalSha256(request);
    const now = new Date().toISOString();
    const action = {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: input.companyId,
      applicationId: input.applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: input.actorId },
      traceId: randomUUID(),
      causationId: mutation.compensatesActionId,
      correlationId: mutation.compensatesActionId,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt: now,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      capability: payloadPublicationCapability,
      riskClass: 2,
      status: "pending_approval",
      request: request as ExternalAction["request"],
      requestSha256,
      idempotencyKey: mutation.idempotencyKey,
      approvalId: randomUUID(),
      providerReference: context.draft.providerDocumentId,
    } satisfies ExternalAction;
    return this.actions.propose(action, mutation.scheduledFor);
  }
}

function toDiffEntry(value: {
  type: "CREATE" | "REMOVE" | "CHANGE";
  path: (string | number)[];
  value?: unknown;
  oldValue?: unknown;
}): PayloadDraftDiffEntry {
  return {
    type: value.type,
    path: value.path,
    ...(value.value !== undefined ? { value: value.value as never } : {}),
    ...(value.oldValue !== undefined
      ? { oldValue: value.oldValue as never }
      : {}),
  };
}
