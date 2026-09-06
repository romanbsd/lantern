import { Router } from "express";
import {
  ApplicationIdSchema,
  PayloadDraftMutationInputSchema,
} from "@lantern/contracts";
import type { PayloadDraftService } from "@lantern/publishing";
import { operatorFrom } from "../http.js";
import type { OperatorCommandService } from "../operator-command-service.js";

export function createContentDraftsRouter(
  drafts: Pick<PayloadDraftService, "list">,
  commands: OperatorCommandService,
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
      const action = await commands.proposePayloadDraft(
        applicationId,
        mutation,
        operatorFrom(response).id,
      );
      response.status(202).json(action);
    },
  );

  return router;
}
