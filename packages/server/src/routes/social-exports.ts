import { Router } from "express";
import { ZodError } from "zod";
import {
  ApplicationIdSchema,
  CampaignIdSchema,
  SocialExportPackageRequestSchema,
  SocialExportPackageRevisionSchema,
  SocialExportPackageSchema,
  SocialManualPublicationRequestSchema,
} from "@lantern/contracts";
import { socialExportBundle, renderSocialExportMarkdown } from "@lantern/core";
import type { SocialExportStore } from "@lantern/db";
import { operatorFrom } from "../http.js";
import type { SocialExportCommandService } from "../social-export-command-service.js";

const RevisionSchema = SocialExportPackageRevisionSchema.shape.revision;
const PackageIdSchema = SocialExportPackageSchema.shape.id;

/**
 * Campaign-scoped create/list routes. The POST body carries its own
 * campaignId; it must match the request path or the request is rejected.
 */
export function createCampaignSocialExportsRouter(
  commands: SocialExportCommandService,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string; campaignId: string }>(
    "/",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const campaignId = CampaignIdSchema.parse(request.params.campaignId);
      response.json({
        packages: await commands.listSocialExportPackages(
          applicationId,
          campaignId,
        ),
      });
    },
  );

  router.post<{ applicationId: string; campaignId: string }>(
    "/",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const campaignId = CampaignIdSchema.parse(request.params.campaignId);
      const input = SocialExportPackageRequestSchema.parse(request.body);
      if (input.campaignId !== campaignId) {
        throw new ZodError([
          {
            code: "custom",
            path: ["campaignId"],
            message: "campaignId does not match the request path",
          },
        ]);
      }
      const revision = await commands.createSocialExportPackage(
        applicationId,
        input,
        operatorFrom(response).id,
      );
      response.status(201).json(revision);
    },
  );

  return router;
}

/**
 * Application-scoped package revision read/export/archive routes. Read and
 * export responses are always derived from the stored canonical revision.
 */
export function createSocialExportPackagesRouter(
  store: SocialExportStore,
  commands: SocialExportCommandService,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{
    applicationId: string;
    packageId: string;
    revision: string;
  }>("/:packageId/revisions/:revision", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const packageId = PackageIdSchema.parse(request.params.packageId);
    const revision = RevisionSchema.parse(Number(request.params.revision));
    response.json(await store.getRevision(applicationId, packageId, revision));
  });

  router.get<{
    applicationId: string;
    packageId: string;
    revision: string;
  }>(
    "/:packageId/revisions/:revision/export.json",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const packageId = PackageIdSchema.parse(request.params.packageId);
      const revision = RevisionSchema.parse(Number(request.params.revision));
      const stored = await store.getRevision(
        applicationId,
        packageId,
        revision,
      );
      response.set("Content-Type", "application/json; charset=utf-8");
      response.set(
        "Content-Disposition",
        `attachment; filename="social-export-${packageId}-r${String(stored.revision)}.json"`,
      );
      response.send(JSON.stringify(socialExportBundle(stored), null, 2));
    },
  );

  router.get<{
    applicationId: string;
    packageId: string;
    revision: string;
  }>("/:packageId/revisions/:revision/export.md", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const packageId = PackageIdSchema.parse(request.params.packageId);
    const revision = RevisionSchema.parse(Number(request.params.revision));
    const stored = await store.getRevision(applicationId, packageId, revision);
    response.set("Content-Type", "text/markdown; charset=utf-8");
    response.set(
      "Content-Disposition",
      `attachment; filename="social-export-${packageId}-r${String(stored.revision)}.md"`,
    );
    response.send(renderSocialExportMarkdown(stored));
  });

  router.post<{
    applicationId: string;
    packageId: string;
    revision: string;
  }>(
    "/:packageId/revisions/:revision/manual-publications",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const packageId = PackageIdSchema.parse(request.params.packageId);
      const revision = RevisionSchema.parse(Number(request.params.revision));
      const input = SocialManualPublicationRequestSchema.parse(request.body);
      const publication = await commands.archiveSocialPublication(
        applicationId,
        packageId,
        revision,
        input,
        operatorFrom(response).id,
      );
      response.status(201).json(publication);
    },
  );

  return router;
}
