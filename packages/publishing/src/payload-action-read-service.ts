import type { ExternalAction } from "@lantern/company-model";
import {
  ApplicationIdSchema,
  PayloadActionDetailSchema,
  PayloadPublicationActionRequestSchema,
  PayloadPublicationRecordSchema,
  type PayloadActionDetail,
  type PayloadMutationReceipt,
} from "@lantern/contracts";
import { canonicalSha256, ExternalActionNotFoundError } from "@lantern/db";
import { z } from "zod";
import {
  payloadPublicationCapability,
  type PayloadPublicationRepository,
} from "./publications.js";

/** Metadata-only projection shared by HTTP and the authenticated operator dashboard. */
export class PayloadActionReadService {
  constructor(
    private readonly actions: {
      get(
        applicationId: string,
        actionId: string,
      ): Promise<ExternalAction | null>;
    },
    private readonly publications: Pick<
      PayloadPublicationRepository,
      "getMutationReceipt" | "getByAction"
    >,
  ) {}

  async get(
    rawApplicationId: string,
    rawActionId: string,
  ): Promise<PayloadActionDetail> {
    const applicationId =
      ApplicationIdSchema.parse(rawApplicationId).toLowerCase();
    const actionId = z.uuid().parse(rawActionId).toLowerCase();
    const action = await this.actions.get(applicationId, actionId);
    if (
      action?.capability !== payloadPublicationCapability ||
      action.applicationId.toLowerCase() !== applicationId ||
      action.id.toLowerCase() !== actionId
    )
      throw new ExternalActionNotFoundError(
        "Payload action not found in this application",
      );
    const request = PayloadPublicationActionRequestSchema.parse(action.request);
    if (
      request.applicationId.toLowerCase() !== applicationId ||
      canonicalSha256(request) !== action.requestSha256
    )
      throw new Error("Payload action request identity mismatch");
    const [receipt, publication] = await Promise.all([
      this.publications.getMutationReceipt(applicationId, actionId),
      this.publications.getByAction(applicationId, actionId),
    ]);
    const matchesRequest = (
      record: Pick<
        PayloadMutationReceipt,
        "operation" | "canonicalUrl" | "status"
      >,
    ) =>
      record.operation === request.mutation.operation &&
      record.canonicalUrl === request.canonicalUrl &&
      record.status === request.targetStatus;
    if (receipt && !matchesRequest(receipt))
      throw new Error("Payload receipt request mismatch");
    if (publication) {
      const p = PayloadPublicationRecordSchema.parse(publication);
      if (
        p.applicationId.toLowerCase() !== applicationId ||
        p.actionId.toLowerCase() !== actionId ||
        !matchesRequest(p)
      )
        throw new Error("Payload publication identity mismatch");
    }
    return PayloadActionDetailSchema.parse({
      applicationId,
      actionId,
      companyId: action.companyId.toLowerCase(),
      requestSha256: action.requestSha256,
      currentStatus: action.status,
      publicationRecorded: publication !== null,
      receipt,
    });
  }
}
