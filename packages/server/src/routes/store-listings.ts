import { Router } from "express";
import { z } from "zod";
import {
  ApplicationIdSchema,
  StoreListingProposalInputSchema,
  StoreListingSnapshotInputSchema,
  StorePlatformSchema,
} from "@lantern/contracts";
import type { StoreListingStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { operatorFrom } from "../http.js";

const ListSnapshotQuerySchema = z
  .object({
    platform: StorePlatformSchema.optional(),
    externalAppId: z.string().min(1).max(500).optional(),
  })
  .strict();

export function createStoreListingsRouter(
  store: StoreListingStore,
  audit: AuditRecorder,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>(
    "/snapshots",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const filter = ListSnapshotQuerySchema.parse(request.query);
      response.json({
        snapshots: await store.listSnapshots(applicationId, {
          ...(filter.platform ? { platform: filter.platform } : {}),
          ...(filter.externalAppId
            ? { externalAppId: filter.externalAppId }
            : {}),
        }),
      });
    },
  );

  router.post<{ applicationId: string }>(
    "/snapshots",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const snapshot = await store.recordSnapshot(
        applicationId,
        StoreListingSnapshotInputSchema.parse(request.body),
        operatorFrom(response).id,
      );
      await audit({
        eventType: "store_listing.snapshot_recorded",
        message: "Store listing snapshot recorded",
        applicationId,
        actor: { kind: "human", id: operatorFrom(response).id },
        metadata: {
          externalAppId: snapshot.externalAppId,
          platform: snapshot.platform,
          revisionSha256: snapshot.revisionSha256,
          snapshotId: snapshot.id,
          version: snapshot.version,
        },
      });
      response.status(201).json(snapshot);
    },
  );

  router.get<{ applicationId: string }>(
    "/proposals",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      response.json({
        proposals: await store.listProposals(applicationId),
      });
    },
  );

  router.post<{ applicationId: string }>(
    "/proposals",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const proposal = await store.createProposal(
        applicationId,
        StoreListingProposalInputSchema.parse(request.body),
        operatorFrom(response).id,
      );
      await audit({
        eventType: "store_listing.proposal_created",
        message: "Store listing proposal created",
        applicationId,
        actor: { kind: "human", id: operatorFrom(response).id },
        metadata: {
          baseRevisionSha256: proposal.baseRevisionSha256,
          diffCount: proposal.diff.length,
          externalAppId: proposal.externalAppId,
          platform: proposal.platform,
          proposalId: proposal.id,
          targetContentSha256: proposal.targetContentSha256,
        },
      });
      response.status(201).json(proposal);
    },
  );

  router.get<{ applicationId: string; proposalId: string }>(
    "/proposals/:proposalId/current",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const proposalId = z.uuid().parse(request.params.proposalId);
      response.json(
        await store.requireCurrentProposal(applicationId, proposalId),
      );
    },
  );

  return router;
}
