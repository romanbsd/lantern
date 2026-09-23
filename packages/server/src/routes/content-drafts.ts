import { Router } from "express";
import {
  ApplicationIdSchema,
  PayloadDraftMutationInputSchema,
  PayloadPublicationMutationInputSchema,
} from "@lantern/contracts";
import type {
  PayloadDraftService,
  PayloadPublicationService,
} from "@lantern/publishing";
import { operatorFrom } from "../http.js";
import type { ExternalActionProposalService } from "../external-action-proposal-service.js";

export function createContentDraftsRouter(
  drafts: Pick<PayloadDraftService, "list">,
  publications: Pick<PayloadPublicationService, "list">,
  proposals: ExternalActionProposalService,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json({ drafts: await drafts.list(applicationId) });
  });

  router.post<{ applicationId: string }>(
    "/actions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const mutation = PayloadDraftMutationInputSchema.parse(request.body);
      const action = await proposals.proposePayloadDraft(
        applicationId,
        mutation,
        operatorFrom(response).id,
      );
      response.status(202).json(action);
    },
  );

  router.get<{ applicationId: string }>(
    "/publications",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      response.json({ publications: await publications.list(applicationId) });
    },
  );

  router.post<{ applicationId: string }>(
    "/publication-actions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const mutation = PayloadPublicationMutationInputSchema.parse(
        request.body,
      );
      const action = await proposals.proposePayloadPublication(
        applicationId,
        mutation,
        operatorFrom(response).id,
      );
      response.status(202).json(action);
    },
  );

  return router;
}
