import { Router } from "express";
import {
  ApplicationIdSchema,
  SocialPublicationProposalInputSchema,
  mastodonPublicationCapability,
} from "@lantern/contracts";
import { operatorFrom } from "../http.js";
import type { ExternalActionCommandStore } from "../operator-command-service.js";
import type { ExternalActionProposalService } from "../external-action-proposal-service.js";

function requestPackageId(request: unknown): string | undefined {
  if (
    typeof request !== "object" ||
    request === null ||
    Array.isArray(request)
  ) {
    return undefined;
  }
  const packageId = (request as Record<string, unknown>).packageId;
  return typeof packageId === "string" ? packageId : undefined;
}

/**
 * Read/propose routes for official (Mastodon) social publications. Reuses
 * the generic external-action list for reads and filters down to this
 * capability; approve/reject continues to go through the generic
 * external-actions resolve route.
 */
export function createSocialPublisherRouter(
  store: Pick<ExternalActionCommandStore, "list">,
  proposals: ExternalActionProposalService,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const packageId =
      typeof request.query.packageId === "string"
        ? request.query.packageId
        : undefined;
    const actions = await store.list(applicationId);
    const publications = actions.filter(
      (action) =>
        action.capability === mastodonPublicationCapability &&
        (!packageId || requestPackageId(action.request) === packageId),
    );
    response.json({ publications });
  });

  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const input = SocialPublicationProposalInputSchema.parse(request.body);
    const action = await proposals.proposeSocialPublication(
      applicationId,
      input,
      operatorFrom(response).id,
    );
    response.status(201).json(action);
  });

  return router;
}
