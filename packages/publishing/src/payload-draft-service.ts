import { randomUUID } from "node:crypto";
import type { ExternalAction } from "@lantern/company-model";
import {
  PayloadDraftMutationInputSchema,
  type PayloadContentDraft,
  type PayloadDraftMutationInput,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/db";
import { buildPayloadDraftActionRequest } from "./drafts.js";
import { payloadDraftCapability } from "./payload-draft-adapter.js";
import type { PayloadDraftRepository } from "./payload-draft-repository.js";

export interface PayloadDraftActionStore {
  propose(action: ExternalAction): Promise<ExternalAction>;
}

export class PayloadDraftAssetNotFoundError extends Error {
  override readonly name = "PayloadDraftAssetNotFoundError";
}

export class PayloadDraftService {
  constructor(
    private readonly drafts: PayloadDraftRepository,
    private readonly actions: PayloadDraftActionStore,
  ) {}

  list(applicationId: string): Promise<readonly PayloadContentDraft[]> {
    return this.drafts.list(applicationId);
  }

  async propose(input: {
    companyId: string;
    applicationId: string;
    applicationSlug: string;
    mutation: PayloadDraftMutationInput;
    actorId: string;
  }): Promise<ExternalAction> {
    const mutation = PayloadDraftMutationInputSchema.parse(input.mutation);
    if (!(await this.drafts.hasAsset(input.applicationId, mutation.assetId))) {
      throw new PayloadDraftAssetNotFoundError(
        "Asset was not found in the requested application",
      );
    }
    const locale =
      mutation.operation === "archive"
        ? mutation.locale
        : mutation.content.locale;
    const current = await this.drafts.get(
      input.applicationId,
      mutation.assetId,
      locale,
    );
    const request = buildPayloadDraftActionRequest({
      applicationId: input.applicationId,
      applicationSlug: input.applicationSlug,
      mutation,
      current,
    });
    const requestSha256 = canonicalSha256(request);
    const now = new Date().toISOString();
    return this.actions.propose({
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: input.companyId,
      applicationId: input.applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: input.actorId },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt: now,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      capability: payloadDraftCapability,
      riskClass: 1,
      status: "pending_approval",
      request: request as unknown as ExternalAction["request"],
      requestSha256,
      idempotencyKey: mutation.idempotencyKey,
      approvalId: randomUUID(),
      providerReference: current?.providerDocumentId ?? null,
    });
  }
}
