import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Client,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/client";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/client/stdio";
import {
  GooglePlayOpenTestingResultSchema,
  GooglePlayReleaseLifecycleObservationSchema,
  GooglePlayReleaseSubmissionResultSchema,
  GooglePlayPublicationResultSchema,
  StoreListingContentSchema,
  googlePlayMcpAdapterRevision,
  googlePlayMcpOpenTestingMethods,
  googlePlayMcpReleaseLifecycleMethods,
  googlePlayMcpPublicationMethods,
  googlePlayMcpReleaseSubmissionMethods,
  googlePlayMcpReadSessionMethods,
  googlePlayMcpScreenshotReadMethods,
  MAX_STORE_LISTING_SCREENSHOTS,
  type GooglePlayOpenTestingResult,
  type GooglePlayProviderReleaseLifecycle,
  type GooglePlayReleaseLifecycleObservation,
  type GooglePlayReleaseLifecycleState,
  type GooglePlayReleaseNote,
  type GooglePlayReleaseSubmissionResult,
  type GooglePlayPublicationResult,
  type StoreListingContent,
  type StoreListingLocalization,
  type StoreListingProposal,
  type StoreListingSnapshot,
} from "@lantern/contracts";
import {
  StoreListingPlanError,
  validateStoreListingProposalBase,
} from "@lantern/core";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { z } from "zod";
import {
  GooglePlayScreenshotPageSchema,
  MAX_GOOGLE_PLAY_SCREENSHOT_READS,
  googlePlayScreenshotTypes,
  type GooglePlayScreenshotSource,
} from "./google-play-screenshots.js";

export { googlePlayMcpAdapterRevision };
export const MAX_GOOGLE_PLAY_MCP_RESULT_BYTES = 512 * 1_024;
// Discovery includes all generated API schemas (~1.5 MiB), not a single tool result.
const MAX_GOOGLE_PLAY_MCP_MESSAGE_BYTES = 4 * 1_024 * 1_024;

const InsertResultSchema = z
  .object({ id: z.string().trim().min(1).max(500) })
  .loose();
const DetailsResultSchema = z
  .object({ defaultLanguage: z.string().trim().min(2).max(35) })
  .loose();
const ListingSchema = z
  .object({
    language: z.string().trim().min(2).max(35),
    title: z.string().trim().min(1).max(200),
    shortDescription: z.string().max(500).optional(),
    fullDescription: z.string().max(10_000).optional(),
    video: z.string().max(2_000).optional(),
  })
  .loose();
const ListingsResultSchema = z
  .object({ listings: ListingSchema.array().min(1).max(200) })
  .loose();
const BundleSchema = z
  .object({
    versionCode: z.number().int().positive(),
    sha256: z.string().optional(),
  })
  .loose();
const BundlesResultSchema = z
  .object({ bundles: BundleSchema.array().default([]) })
  .loose();

const ReleaseLifecycleResultSchema = z
  .object({
    releases: z
      .array(
        z
          .object({
            releaseName: z.string().trim().min(1).max(200).optional(),
            releaseLifecycleState: z.enum([
              "RELEASE_LIFECYCLE_STATE_UNSPECIFIED",
              "RELEASE_LIFECYCLE_STATE_DRAFT",
              "RELEASE_LIFECYCLE_STATE_NOT_SENT_FOR_REVIEW",
              "RELEASE_LIFECYCLE_STATE_IN_REVIEW",
              "RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED",
              "RELEASE_LIFECYCLE_STATE_NOT_APPROVED",
              "RELEASE_LIFECYCLE_STATE_PUBLISHED",
            ]),
            activeArtifacts: z
              .array(
                z.object({ versionCode: z.number().int().positive() }).loose(),
              )
              .default([]),
          })
          .loose(),
      )
      .max(20)
      .default([]),
  })
  .loose();
const TrackResultSchema = z
  .object({
    track: z.string().optional(),
    releases: z
      .array(
        z
          .object({
            name: z.string().optional(),
            status: z.string(),
            versionCodes: z.array(z.string()).default([]),
            releaseNotes: z
              .array(
                z
                  .object({
                    language: z.string(),
                    text: z.string(),
                  })
                  .loose(),
              )
              .optional(),
          })
          .loose(),
      )
      .default([]),
  })
  .loose();

export type GooglePlayMcpListing = {
  content: StoreListingContent;
  providerResultSha256Input: unknown;
  screenshotSources?: readonly GooglePlayScreenshotSource[];
};

export type GooglePlayMcpInvoker = {
  listTools: () => Promise<readonly Pick<Tool, "name">[]>;
  callTool: (
    name: string,
    arguments_: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
};

export class GooglePlayMcpError extends Error {
  override readonly name = "GooglePlayMcpError";

  constructor(
    message: string,
    readonly kind:
      | "configuration"
      | "contract"
      | "provider"
      | "timeout"
      | "unavailable"
      | "cleanup_failed"
      | "reconciliation_required",
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export class GooglePlayMcpListingCollector {
  constructor(
    private readonly invoker: GooglePlayMcpInvoker,
    private readonly logger?: LanternLogger,
  ) {}

  async collect(
    packageName: string,
    includeScreenshots = false,
  ): Promise<GooglePlayMcpListing> {
    const startedAt = Date.now();
    await this.assertRequiredMethods(
      includeScreenshots
        ? googlePlayMcpScreenshotReadMethods
        : googlePlayMcpReadSessionMethods,
    );
    let editId: string | undefined;
    let operation:
      | { readonly ok: true; readonly value: GooglePlayMcpListing }
      | { readonly ok: false; readonly error: unknown };
    try {
      const inserted = InsertResultSchema.parse(
        await this.invoker.callTool("edits_insert", {
          packageName,
          body: {},
        }),
      );
      editId = inserted.id;
      // Keep one bounded session strictly ordered so deletion cannot race a
      // still-running sibling read after Promise.all rejects early.
      const detailsRaw = await this.invoker.callTool("edits_details_get", {
        packageName,
        editId,
      });
      const listingsRaw = await this.invoker.callTool("edits_listings_list", {
        packageName,
        editId,
      });
      const details = DetailsResultSchema.parse(detailsRaw);
      const listings = ListingsResultSchema.parse(listingsRaw);
      const content = normalizeListing(
        details.defaultLanguage,
        listings.listings,
      );
      const screenshots: GooglePlayScreenshotSource[] = [];
      const screenshotPages: unknown[] = [];
      if (includeScreenshots) {
        if (
          content.localizations.length * googlePlayScreenshotTypes.length >
          MAX_GOOGLE_PLAY_SCREENSHOT_READS
        )
          throw new GooglePlayMcpError(
            "Screenshot collection exceeds its read limit",
            "contract",
            false,
          );
        for (const localization of content.localizations) {
          for (const deviceClass of googlePlayScreenshotTypes) {
            const rawPage = await this.invoker.callTool("edits_images_list", {
              packageName,
              editId,
              language: localization.locale,
              imageType: deviceClass,
            });
            const page = GooglePlayScreenshotPageSchema.parse(rawPage);
            screenshotPages.push({
              locale: localization.locale,
              imageType: deviceClass,
              response: rawPage,
            });
            if (
              new Set(page.images.map((image) => image.id)).size !==
              page.images.length
            )
              throw new GooglePlayMcpError(
                "Screenshot page contains duplicate source IDs",
                "contract",
                false,
              );
            screenshots.push(
              ...page.images.map((image, position) => ({
                ...image,
                locale: localization.locale,
                deviceClass,
                position,
              })),
            );
            if (screenshots.length > MAX_STORE_LISTING_SCREENSHOTS)
              throw new GooglePlayMcpError(
                "Screenshot collection exceeds its image limit",
                "contract",
                false,
              );
          }
        }
      }
      operation = {
        ok: true,
        value: {
          content,
          providerResultSha256Input: {
            details: detailsRaw,
            listings: listingsRaw,
            ...(includeScreenshots ? { screenshots: screenshotPages } : {}),
          },
          ...(includeScreenshots ? { screenshotSources: screenshots } : {}),
        },
      };
    } catch (error) {
      operation = { ok: false, error };
    }

    let cleanupError: unknown;
    if (editId) {
      try {
        await this.invoker.callTool("edits_delete", { packageName, editId });
      } catch (error) {
        cleanupError = error;
      }
    }
    if (cleanupError) {
      const error = new GooglePlayMcpError(
        "Google Play MCP read-session edit could not be deleted",
        "cleanup_failed",
        false,
        { cause: cleanupError },
      );
      this.logger?.error(
        {
          err: normalizeError(error),
          eventType: "adapter.google_play_mcp.cleanup_failed",
          packageName,
        },
        error.message,
      );
      throw error;
    }
    if (!operation.ok) {
      throw normalizeMcpError(operation.error);
    }
    this.logger?.info(
      {
        eventType: "adapter.google_play_mcp.completed",
        packageName,
        durationMs: Date.now() - startedAt,
        localizationCount: operation.value.content.localizations.length,
      },
      "Google Play MCP listing collection completed",
    );
    return operation.value;
  }

  async publishProposal(
    proposal: StoreListingProposal,
    packageName: string,
    baseSnapshot: StoreListingSnapshot,
  ): Promise<GooglePlayPublicationResult> {
    try {
      ({ proposal, baseSnapshot } = validateStoreListingProposalBase(
        proposal,
        baseSnapshot,
      ));
    } catch (error) {
      if (!(error instanceof StoreListingPlanError)) throw error;
      throw new GooglePlayMcpError(error.message, "contract", false, {
        cause: error,
      });
    }
    assertGooglePlayProposal(proposal);
    if (proposal.externalAppId !== packageName)
      throw new GooglePlayMcpError(
        "Google Play publication package does not match its approved proposal",
        "contract",
        false,
      );
    await this.assertRequiredMethods(googlePlayMcpPublicationMethods);
    const editId = await this.insertEdit(packageName);
    let commitDispatched = false;
    try {
      const before = ListingsResultSchema.parse(
        await this.invoker.callTool("edits_listings_list", {
          packageName,
          editId,
        }),
      ).listings;
      const fresh = providerMetadataSignature(before);
      if (
        fresh !== metadataSignature(baseSnapshot.content.localizations) &&
        fresh !== metadataSignature(proposal.targetContent.localizations)
      )
        throw new GooglePlayMcpError(
          "Google Play listing metadata changed since the approved snapshot",
          "contract",
          false,
        );
      const operations = publicationOperations(before, proposal);
      for (const operation of operations) {
        if (operation.operation === "unchanged") continue;
        const localization = proposal.targetContent.localizations.find(
          (candidate) => candidate.locale === operation.locale,
        );
        if (!localization)
          throw new GooglePlayMcpError(
            "Google Play publication plan lost its localization",
            "contract",
            false,
          );
        const existing = before.find(
          (candidate) => candidate.language === operation.locale,
        );
        await this.invoker.callTool(
          existing ? "edits_listings_patch" : "edits_listings_update",
          {
            packageName,
            editId,
            language: operation.locale,
            body: existing
              ? changedListingBody(localization, operation.changedFields)
              : completeListingBody(localization),
          },
        );
      }

      if (
        operations.every((operation) => operation.operation === "unchanged")
      ) {
        await this.deleteEdit(packageName, editId);
        return publicationResult(
          proposal,
          packageName,
          null,
          false,
          operations,
          before,
        );
      }

      await this.invoker.callTool("edits_validate", { packageName, editId });
      const staged = ListingsResultSchema.parse(
        await this.invoker.callTool("edits_listings_list", {
          packageName,
          editId,
        }),
      ).listings;
      assertPublishedListings(staged, proposal);
      commitDispatched = true;
      await this.invoker.callTool("edits_commit", {
        packageName,
        editId,
        changesInReviewBehavior: "ERROR_IF_IN_REVIEW",
        // Publication submits the approved metadata for review. The rejection-
        // recovery flag is not a generic staging switch and Google can reject it.
      });

      const readbackEditId = await this.insertEdit(packageName);
      try {
        const resulting = ListingsResultSchema.parse(
          await this.invoker.callTool("edits_listings_list", {
            packageName,
            editId: readbackEditId,
          }),
        ).listings;
        assertPublishedListings(resulting, proposal);
        await this.deleteEdit(packageName, readbackEditId);
        return publicationResult(
          proposal,
          packageName,
          editId,
          true,
          operations,
          resulting,
        );
      } catch (error) {
        throw reconciliation(error);
      }
    } catch (error) {
      if (commitDispatched) throw reconciliation(error);
      try {
        await this.deleteEdit(packageName, editId);
      } catch (cleanupError) {
        throw reconciliation(
          new AggregateError(
            [error, cleanupError],
            "Google Play publication and edit cleanup failed",
          ),
        );
      }
      throw normalizeMcpError(error);
    }
  }

  async submitBundle(input: {
    packageName: string;
    mediaFile: string;
    artifactId: string;
    artifactSha256: string;
    artifactByteSize: number;
    expectedVersionCode: number;
    track: string;
    releaseName: string;
  }): Promise<GooglePlayReleaseSubmissionResult> {
    await this.assertRequiredMethods(googlePlayMcpReleaseSubmissionMethods);
    const editId = await this.insertEdit(input.packageName);
    let commitDispatched = false;
    try {
      const uploaded = BundleSchema.parse(
        await this.invoker.callTool("edits_bundles_upload", {
          packageName: input.packageName,
          editId,
          mediaFile: input.mediaFile,
        }),
      );
      const versionCode = uploaded.versionCode;
      if (
        versionCode !== input.expectedVersionCode ||
        uploaded.sha256?.toLowerCase() !== input.artifactSha256
      ) {
        throw new GooglePlayMcpError(
          "Uploaded bundle identity does not match the approved artifact",
          "contract",
          false,
        );
      }
      const currentTrack = TrackResultSchema.parse(
        await this.invoker.callTool("edits_tracks_get", {
          packageName: input.packageName,
          editId,
          track: input.track,
        }),
      );
      if (
        currentTrack.releases.some((release) =>
          release.versionCodes.includes(String(versionCode)),
        )
      ) {
        throw new GooglePlayMcpError(
          "Uploaded version code already exists on the target track",
          "contract",
          false,
        );
      }
      await this.invoker.callTool("edits_tracks_update", {
        packageName: input.packageName,
        editId,
        track: input.track,
        body: {
          track: input.track,
          releases: [
            ...currentTrack.releases,
            {
              name: input.releaseName,
              status: "draft",
              versionCodes: [String(versionCode)],
            },
          ],
        },
      });
      await this.invoker.callTool("edits_validate", {
        packageName: input.packageName,
        editId,
      });
      commitDispatched = true;
      await this.invoker.callTool("edits_commit", {
        packageName: input.packageName,
        editId,
        changesInReviewBehavior: "ERROR_IF_IN_REVIEW",
        changesNotSentForReview: true,
      });

      await this.assertSubmittedBundle(
        input.packageName,
        input.track,
        versionCode,
      );
      return GooglePlayReleaseSubmissionResultSchema.parse({
        provider: "google-play-mcp",
        observedAt: new Date().toISOString(),
        kind: "release_submission",
        packageName: input.packageName,
        artifactId: input.artifactId,
        artifactSha256: input.artifactSha256,
        artifactByteSize: input.artifactByteSize,
        track: input.track,
        releaseName: input.releaseName,
        releaseStatus: "draft",
        versionCode,
        committedEditId: editId,
        reconciled: true,
      });
    } catch (error) {
      if (commitDispatched) throw reconciliation(error);
      try {
        await this.deleteEdit(input.packageName, editId);
      } catch (cleanupError) {
        throw reconciliation(cleanupError);
      }
      throw normalizeMcpError(error);
    }
  }

  async promoteBundleToOpenTesting(input: {
    packageName: string;
    artifactId: string;
    artifactSha256: string;
    versionCode: number;
    track: string;
    releaseName: string;
    releaseNotes: readonly GooglePlayReleaseNote[];
    changesInReviewBehavior:
      "ERROR_IF_IN_REVIEW" | "CANCEL_IN_REVIEW_AND_SUBMIT";
  }): Promise<GooglePlayOpenTestingResult> {
    await this.assertRequiredMethods(googlePlayMcpOpenTestingMethods);
    const editId = await this.insertEdit(input.packageName);
    let commitDispatched = false;
    try {
      const [bundlesRaw, currentTrackRaw] = await Promise.all([
        this.invoker.callTool("edits_bundles_list", {
          packageName: input.packageName,
          editId,
        }),
        this.invoker.callTool("edits_tracks_get", {
          packageName: input.packageName,
          editId,
          track: input.track,
        }),
      ]);
      const bundles = BundlesResultSchema.parse(bundlesRaw).bundles;
      if (
        bundles.filter((bundle) => bundle.versionCode === input.versionCode)
          .length !== 1
      ) {
        throw new GooglePlayMcpError(
          "Approved version code is not uniquely present in Google Play bundles",
          "contract",
          false,
        );
      }
      const currentTrack = TrackResultSchema.parse(currentTrackRaw);
      const retainedReleases = currentTrack.releases.flatMap((release) => {
        const versionCodes = release.versionCodes.filter(
          (versionCode) => versionCode !== String(input.versionCode),
        );
        return versionCodes.length === 0 ? [] : [{ ...release, versionCodes }];
      });
      const promotedRelease = {
        name: input.releaseName,
        status: "completed",
        versionCodes: [String(input.versionCode)],
        releaseNotes: [...input.releaseNotes],
      };
      await this.invoker.callTool("edits_tracks_update", {
        packageName: input.packageName,
        editId,
        track: input.track,
        body: {
          track: input.track,
          releases: [...retainedReleases, promotedRelease],
        },
      });
      const preview = TrackResultSchema.parse(
        await this.invoker.callTool("edits_tracks_get", {
          packageName: input.packageName,
          editId,
          track: input.track,
        }),
      );
      assertExactPromotedRelease(preview, input);
      await this.invoker.callTool("edits_validate", {
        packageName: input.packageName,
        editId,
      });
      commitDispatched = true;
      await this.invoker.callTool("edits_commit", {
        packageName: input.packageName,
        editId,
        changesInReviewBehavior: input.changesInReviewBehavior,
        changesNotSentForReview: false,
      });
      await this.assertOpenTestingPromotion(input);
      return openTestingResult(input, editId);
    } catch (error) {
      if (commitDispatched) {
        try {
          await this.assertOpenTestingPromotion(input);
          return openTestingResult(input, editId);
        } catch (reconciliationError) {
          throw reconciliation(reconciliationError);
        }
      }
      try {
        await this.deleteEdit(input.packageName, editId);
      } catch (cleanupError) {
        throw reconciliation(cleanupError);
      }
      throw normalizeMcpError(error);
    }
  }

  async observeReleaseLifecycle(input: {
    packageName: string;
    track: string;
    versionCode: number;
  }): Promise<GooglePlayReleaseLifecycleObservation> {
    let raw: unknown;
    let result: z.infer<typeof ReleaseLifecycleResultSchema>;
    try {
      await this.assertRequiredMethods(googlePlayMcpReleaseLifecycleMethods);
      raw = await this.invoker.callTool("applications_tracks_releases_list", {
        parent: `applications/${input.packageName}/tracks/${input.track}`,
      });
      result = ReleaseLifecycleResultSchema.parse(raw);
    } catch (error) {
      throw normalizeMcpError(error);
    }
    const matches = result.releases.filter((release) =>
      release.activeArtifacts.some(
        (artifact) => artifact.versionCode === input.versionCode,
      ),
    );
    if (matches.length > 1) {
      throw new GooglePlayMcpError(
        "Google Play returned more than one lifecycle release for the approved version",
        "contract",
        false,
      );
    }
    const release = matches[0];
    const lifecycleState = release
      ? normalizeReleaseLifecycle(release.releaseLifecycleState)
      : "absent";
    return GooglePlayReleaseLifecycleObservationSchema.parse({
      provider: "google-play-mcp",
      observedAt: new Date().toISOString(),
      packageName: input.packageName,
      track: input.track,
      versionCode: input.versionCode,
      releaseName: release?.releaseName ?? null,
      providerLifecycleState: release?.releaseLifecycleState ?? null,
      lifecycleState,
      dataState: release ? "observed" : "no_data",
      testerVisible: lifecycleState === "published",
      terminal: lifecycleState === "published" || lifecycleState === "rejected",
      matchingReleaseCount: matches.length,
      trackReleaseCount: result.releases.length,
      providerResultSha256: sha256Json(raw),
    });
  }

  private async assertOpenTestingPromotion(input: {
    packageName: string;
    versionCode: number;
    track: string;
    releaseName: string;
    releaseNotes: readonly GooglePlayReleaseNote[];
  }): Promise<void> {
    const editId = await this.insertEdit(input.packageName);
    try {
      const [bundlesRaw, trackRaw] = await Promise.all([
        this.invoker.callTool("edits_bundles_list", {
          packageName: input.packageName,
          editId,
        }),
        this.invoker.callTool("edits_tracks_get", {
          packageName: input.packageName,
          editId,
          track: input.track,
        }),
      ]);
      if (
        !BundlesResultSchema.parse(bundlesRaw).bundles.some(
          (bundle) => bundle.versionCode === input.versionCode,
        )
      ) {
        throw new GooglePlayMcpError(
          "Google Play open-testing readback lost the approved bundle",
          "reconciliation_required",
          false,
        );
      }
      assertExactPromotedRelease(TrackResultSchema.parse(trackRaw), input);
    } finally {
      await this.deleteEdit(input.packageName, editId);
    }
  }

  private async assertSubmittedBundle(
    packageName: string,
    track: string,
    versionCode: number,
  ): Promise<void> {
    const editId = await this.insertEdit(packageName);
    try {
      const [bundles, trackState] = await Promise.all([
        this.invoker.callTool("edits_bundles_list", { packageName, editId }),
        this.invoker.callTool("edits_tracks_get", {
          packageName,
          editId,
          track,
        }),
      ]);
      const hasBundle = BundlesResultSchema.parse(bundles).bundles.some(
        (bundle) => bundle.versionCode === versionCode,
      );
      const hasDraftRelease = TrackResultSchema.parse(trackState).releases.some(
        (release) =>
          release.status === "draft" &&
          release.versionCodes.includes(String(versionCode)),
      );
      if (!hasBundle || !hasDraftRelease) {
        throw new GooglePlayMcpError(
          "Google Play release readback did not match the committed bundle",
          "reconciliation_required",
          false,
        );
      }
    } finally {
      await this.deleteEdit(packageName, editId);
    }
  }

  private async insertEdit(packageName: string): Promise<string> {
    return InsertResultSchema.parse(
      await this.invoker.callTool("edits_insert", {
        packageName,
        body: {},
      }),
    ).id;
  }

  private async deleteEdit(packageName: string, editId: string): Promise<void> {
    await this.invoker.callTool("edits_delete", { packageName, editId });
  }

  private async assertRequiredMethods(
    requiredMethods: readonly string[] = googlePlayMcpReadSessionMethods,
  ): Promise<void> {
    const available = new Set(
      (await this.invoker.listTools()).map((tool) => tool.name),
    );
    const missing = requiredMethods.filter((method) => !available.has(method));
    if (missing.length > 0) {
      throw new GooglePlayMcpError(
        `Google Play MCP is missing required methods: ${missing.join(", ")}`,
        "configuration",
        false,
      );
    }
  }
}

function assertExactPromotedRelease(
  track: z.infer<typeof TrackResultSchema>,
  input: {
    versionCode: number;
    releaseName: string;
    releaseNotes: readonly GooglePlayReleaseNote[];
  },
): void {
  const release = track.releases.find(
    (candidate) =>
      candidate.status === "completed" &&
      candidate.name === input.releaseName &&
      candidate.versionCodes.length === 1 &&
      candidate.versionCodes[0] === String(input.versionCode),
  );
  const expectedNotes = [...input.releaseNotes]
    .sort((left, right) => left.language.localeCompare(right.language))
    .map((note) => `${note.language}\u0000${note.text}`);
  const actualNotes = [...(release?.releaseNotes ?? [])]
    .sort((left, right) => left.language.localeCompare(right.language))
    .map((note) => `${note.language}\u0000${note.text}`);
  if (
    !release ||
    JSON.stringify(actualNotes) !== JSON.stringify(expectedNotes)
  ) {
    throw new GooglePlayMcpError(
      "Google Play open-testing release readback did not match approved intent",
      "reconciliation_required",
      false,
    );
  }
}

function normalizeReleaseLifecycle(
  state: GooglePlayProviderReleaseLifecycle,
): GooglePlayReleaseLifecycleState {
  switch (state) {
    case "RELEASE_LIFECYCLE_STATE_DRAFT":
      return "draft";
    case "RELEASE_LIFECYCLE_STATE_NOT_SENT_FOR_REVIEW":
      return "not_sent_for_review";
    case "RELEASE_LIFECYCLE_STATE_IN_REVIEW":
      return "in_review";
    case "RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED":
      return "approved_not_published";
    case "RELEASE_LIFECYCLE_STATE_NOT_APPROVED":
      return "rejected";
    case "RELEASE_LIFECYCLE_STATE_PUBLISHED":
      return "published";
    case "RELEASE_LIFECYCLE_STATE_UNSPECIFIED":
      return "unknown";
  }
}

function sha256Json(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function openTestingResult(
  input: {
    packageName: string;
    artifactId: string;
    artifactSha256: string;
    versionCode: number;
    track: string;
    releaseName: string;
    releaseNotes: readonly GooglePlayReleaseNote[];
  },
  editId: string,
): GooglePlayOpenTestingResult {
  return GooglePlayOpenTestingResultSchema.parse({
    provider: "google-play-mcp",
    observedAt: new Date().toISOString(),
    kind: "open_testing_promotion",
    packageName: input.packageName,
    artifactId: input.artifactId,
    artifactSha256: input.artifactSha256,
    versionCode: input.versionCode,
    track: input.track,
    releaseName: input.releaseName,
    releaseStatus: "completed",
    releaseNotes: input.releaseNotes,
    lifecycleState: "in_review",
    committedEditId: editId,
    reconciled: true,
  });
}

export type StdioGooglePlayMcpOptions = {
  command: string;
  args?: readonly string[];
  serviceAccountJson: string;
  timeoutMs: number;
  configPath?: string;
  mediaRoot?: string;
  logger?: LanternLogger;
};

export async function withStdioGooglePlayMcp<T>(
  options: StdioGooglePlayMcpOptions,
  execute: (collector: GooglePlayMcpListingCollector) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "lantern-google-play-mcp-"));
  const credentialsPath = join(directory, "service-account.json");
  let client: Client | undefined;
  try {
    await writeFile(credentialsPath, options.serviceAccountJson, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    const environment = {
      ...getDefaultEnvironment(),
      GOOGLE_APPLICATION_CREDENTIALS: credentialsPath,
      ...(options.configPath ? { MCP_FACTORY_CONFIG: options.configPath } : {}),
      ...(options.mediaRoot
        ? { MCP_FACTORY_MEDIA_ROOT: options.mediaRoot }
        : {}),
    };
    const transport = new StdioClientTransport({
      command: options.command,
      ...(options.args ? { args: [...options.args] } : {}),
      env: environment,
      stderr: "pipe",
      maxBufferSize: MAX_GOOGLE_PLAY_MCP_MESSAGE_BYTES,
    });
    transport.stderr?.on("data", (chunk: Buffer | string) => {
      const output = String(chunk);
      options.logger?.debug(
        {
          eventType: "adapter.google_play_mcp.stderr",
          outputBytes: Buffer.byteLength(output, "utf8"),
          outputSha256: createHash("sha256").update(output).digest("hex"),
        },
        "Google Play MCP emitted a diagnostic",
      );
    });
    client = new Client(
      { name: "lantern-worker", version: "0.1.0" },
      { enforceStrictCapabilities: true },
    );
    await client.connect(transport, {
      timeout: options.timeoutMs,
      maxTotalTimeout: options.timeoutMs,
    });
    const connectedClient = client;
    const invoker: GooglePlayMcpInvoker = {
      listTools: async () =>
        (await connectedClient.listTools(undefined, requestOptions(options)))
          .tools,
      callTool: async (name, arguments_) => {
        try {
          return extractGooglePlayMcpToolResult(
            await connectedClient.callTool(
              { name, arguments: { ...arguments_ } },
              requestOptions(options),
            ),
            name,
          );
        } catch (error) {
          const failure = normalizeMcpError(error);
          options.logger?.warn(
            {
              eventType: "adapter.google_play_mcp.tool_failed",
              method: diagnosticMethod(name),
              // SDK transport causes may contain untrusted response text.
              err: normalizeError(
                new GooglePlayMcpError(
                  failure.message,
                  failure.kind,
                  failure.retryable,
                ),
              ),
            },
            "Google Play MCP tool failed; no automatic replay",
          );
          throw failure;
        }
      },
    };
    return await execute(
      new GooglePlayMcpListingCollector(invoker, options.logger),
    );
  } catch (error) {
    throw normalizeMcpError(error);
  } finally {
    if (client) {
      try {
        await client.close();
      } catch (error) {
        options.logger?.error(
          {
            err: normalizeError(error),
            eventType: "adapter.google_play_mcp.client_close_failed",
          },
          "Google Play MCP client close failed",
        );
      }
    }
    await rm(directory, { recursive: true, force: true });
  }
}

function requestOptions(options: StdioGooglePlayMcpOptions) {
  return {
    timeout: options.timeoutMs,
    maxTotalTimeout: options.timeoutMs,
  } as const;
}

export function extractGooglePlayMcpToolResult(
  result: CallToolResult,
  method?: string,
): unknown {
  const serialized = JSON.stringify(
    result.isError ? result : (result.structuredContent ?? result.content),
  );
  if (
    Buffer.byteLength(serialized, "utf8") > MAX_GOOGLE_PLAY_MCP_RESULT_BYTES
  ) {
    throw new GooglePlayMcpError(
      "Google Play MCP result exceeds the configured byte limit",
      "contract",
      false,
    );
  }
  if (result.isError) {
    throw new GooglePlayMcpError(
      toolErrorMessage(result, method),
      "provider",
      false,
    );
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  const textBlocks = result.content.filter(
    (
      block,
    ): block is Extract<(typeof result.content)[number], { type: "text" }> =>
      block.type === "text",
  );
  const [textBlock] = textBlocks;
  if (!textBlock || textBlocks.length !== 1) {
    throw new GooglePlayMcpError(
      "Google Play MCP result must contain structured content or one JSON text block",
      "contract",
      false,
    );
  }
  try {
    return JSON.parse(textBlock.text) as unknown;
  } catch (error) {
    throw new GooglePlayMcpError(
      "Google Play MCP returned invalid JSON",
      "contract",
      false,
      { cause: error },
    );
  }
}

function diagnosticMethod(method?: string): string {
  const methods: readonly string[] = [
    ...googlePlayMcpPublicationMethods,
    ...googlePlayMcpReadSessionMethods,
    ...googlePlayMcpOpenTestingMethods,
    ...googlePlayMcpReleaseLifecycleMethods,
    ...googlePlayMcpReleaseSubmissionMethods,
    ...googlePlayMcpScreenshotReadMethods,
  ];
  return method && methods.includes(method) ? method : "unknown";
}

function toolErrorMessage(result: CallToolResult, method?: string): string {
  const prefix =
    result.content.length > 0
      ? "Google Play MCP tool reported a failure result"
      : "Google Play MCP tool failed without diagnostic content";
  // Older mcp_factory versions expose JSON errors only in the text block.
  // Never retain raw bodies, messages, arbitrary reason codes or metadata.
  const errorSchema = z.object({
    error: z.object({
      code: z.number().int().min(100).max(599).optional(),
      status: z
        .enum([
          "INVALID_ARGUMENT",
          "FAILED_PRECONDITION",
          "PERMISSION_DENIED",
          "UNAUTHENTICATED",
          "NOT_FOUND",
          "RESOURCE_EXHAUSTED",
          "UNAVAILABLE",
          "INTERNAL",
          "DEADLINE_EXCEEDED",
          "ABORTED",
        ])
        .optional(),
      message: z.string().optional(),
    }),
  });
  const structured = z
    .object({
      status: z.number().int().min(100).max(599).optional(),
      body: z.unknown().optional(),
      problem: z.unknown().optional(),
    })
    .safeParse(result.structuredContent);
  let body: unknown = structured.success
    ? (structured.data.body ?? structured.data.problem)
    : undefined;
  if (!body) {
    const block = result.content.find((candidate) => candidate.type === "text");
    if (
      block?.type === "text" &&
      block.text.length <= MAX_GOOGLE_PLAY_MCP_RESULT_BYTES
    ) {
      const start = block.text.indexOf("{");
      if (start !== -1) {
        try {
          body = JSON.parse(block.text.slice(start)) as unknown;
        } catch {
          /* Unparseable diagnostics are represented by a digest only. */
        }
      }
    }
  }
  const parsed = errorSchema.safeParse(body);
  const error = parsed.success ? parsed.data.error : undefined;
  const status = structured.success
    ? (structured.data.status ?? error?.code)
    : error?.code;
  const message = error?.message ?? "";
  const reason =
    /changes(?:NotSentForReview| not sent for review).*(?:not (?:allowed|supported)|(?:must|should) not be set)/i.test(
      message,
    )
      ? "changes_not_sent_for_review_not_allowed"
      : /changes cannot be sent for review automatically/i.test(message)
        ? "manual_review_required"
        : /changes (?:already |currently )?in review/i.test(message)
          ? "changes_already_in_review"
          : "unknown";
  const digest = createHash("sha256")
    .update(JSON.stringify(result))
    .digest("hex");
  return `${prefix}; method=${diagnosticMethod(method)}; httpStatus=${String(status ?? "unknown")}; providerStatus=${error?.status ?? "unknown"}; reason=${reason}; diagnosticSha256=${digest}`;
}

function normalizeListing(
  defaultLanguage: string,
  listings: readonly z.infer<typeof ListingSchema>[],
): StoreListingContent {
  const localizations = [...listings]
    .sort((left, right) => left.language.localeCompare(right.language))
    .map((listing) => ({
      locale: listing.language,
      name: listing.title,
      subtitle: null,
      shortDescription: listing.shortDescription ?? null,
      fullDescription: listing.fullDescription ?? null,
      promotionalText: null,
      keywords: [],
      releaseNotes: null,
    }));
  return StoreListingContentSchema.parse({
    defaultLocale: defaultLanguage,
    localizations,
    screenshots: [],
    rating: null,
    reviews: [],
  });
}

type PublishedField = "title" | "shortDescription" | "fullDescription";
type PublicationOperation = {
  locale: string;
  operation: "created" | "updated" | "unchanged";
  changedFields: PublishedField[];
};

function assertGooglePlayProposal(proposal: StoreListingProposal): void {
  if (proposal.platform !== "google_play" || proposal.status !== "current")
    throw new GooglePlayMcpError(
      "Google Play publication requires a current Google Play proposal",
      "contract",
      false,
    );
  if (
    proposal.targetContent.localizations.some(
      (locale) =>
        locale.subtitle !== null ||
        locale.promotionalText !== null ||
        locale.keywords.length !== 0 ||
        locale.releaseNotes !== null,
    )
  )
    throw new GooglePlayMcpError(
      "Google Play publication cannot apply unsupported localization fields",
      "contract",
      false,
    );
  const unsupported = proposal.diff.some(
    (entry) => !isSupportedGooglePlayDiff(entry),
  );
  if (unsupported)
    throw new GooglePlayMcpError(
      "Google Play proposal contains unsupported metadata changes",
      "contract",
      false,
    );
}

function isSupportedGooglePlayDiff(
  entry: StoreListingProposal["diff"][number],
): boolean {
  const [root, index, field, ...remainder] = entry.path;
  if (root !== "localizations" || typeof index !== "number") return false;
  if (remainder.length > 0) return false;
  // A whole localization may only be added. Removing or replacing it would
  // require a listing-delete operation, which this bounded actuator excludes.
  if (field === undefined) return entry.type === "CREATE";
  return ["name", "shortDescription", "fullDescription"].includes(
    String(field),
  );
}

function publicationOperations(
  before: readonly z.infer<typeof ListingSchema>[],
  proposal: StoreListingProposal,
): PublicationOperation[] {
  return proposal.targetContent.localizations.map((localization) => {
    const existing = before.find(
      (listing) => listing.language === localization.locale,
    );
    if (!existing)
      return {
        locale: localization.locale,
        operation: "created" as const,
        changedFields: [
          "title",
          "shortDescription",
          "fullDescription",
        ] as PublishedField[],
      };
    const changedFields: PublishedField[] = [];
    if (existing.title !== localization.name) changedFields.push("title");
    if ((existing.shortDescription ?? null) !== localization.shortDescription)
      changedFields.push("shortDescription");
    if ((existing.fullDescription ?? null) !== localization.fullDescription)
      changedFields.push("fullDescription");
    return {
      locale: localization.locale,
      operation: changedFields.length > 0 ? "updated" : "unchanged",
      changedFields,
    };
  });
}

function completeListingBody(localization: StoreListingLocalization) {
  return {
    language: localization.locale,
    title: localization.name,
    shortDescription: localization.shortDescription ?? "",
    fullDescription: localization.fullDescription ?? "",
  };
}

function changedListingBody(
  localization: StoreListingLocalization,
  fields: readonly PublishedField[],
): Record<string, string> {
  const body: Record<string, string> = {};
  if (fields.includes("title")) body.title = localization.name;
  if (fields.includes("shortDescription"))
    body.shortDescription = localization.shortDescription ?? "";
  if (fields.includes("fullDescription"))
    body.fullDescription = localization.fullDescription ?? "";
  return body;
}

function assertPublishedListings(
  listings: readonly z.infer<typeof ListingSchema>[],
  proposal: StoreListingProposal,
): void {
  if (
    providerMetadataSignature(listings) !==
    metadataSignature(proposal.targetContent.localizations)
  ) {
    const mismatching = proposal.targetContent.localizations.find(
      (expected) => {
        const actual = listings.find(
          (item) => item.language === expected.locale,
        );
        return (
          !actual ||
          providerMetadataSignature([actual]) !== metadataSignature([expected])
        );
      },
    );
    throw new GooglePlayMcpError(
      mismatching
        ? `Google Play readback does not match approved locale ${mismatching.locale}`
        : "Google Play readback includes unexpected locale membership",
      "reconciliation_required",
      false,
    );
  }
}

function metadataSignature(
  localizations: readonly Pick<
    StoreListingLocalization,
    "locale" | "name" | "shortDescription" | "fullDescription"
  >[],
): string {
  if (
    new Set(localizations.map((item) => item.locale)).size !==
    localizations.length
  )
    throw new GooglePlayMcpError(
      "Google Play listing locale identities must be unique",
      "contract",
      false,
    );
  return JSON.stringify(
    [...localizations]
      .sort((left, right) => left.locale.localeCompare(right.locale))
      .map((item) => ({
        locale: item.locale,
        name: item.name,
        shortDescription: item.shortDescription ?? null,
        fullDescription: item.fullDescription ?? null,
      })),
  );
}

function providerMetadataSignature(
  listings: readonly z.infer<typeof ListingSchema>[],
): string {
  return metadataSignature(
    listings.map((item) => ({
      locale: item.language,
      name: item.title,
      shortDescription: item.shortDescription ?? null,
      fullDescription: item.fullDescription ?? null,
    })),
  );
}

function publicationResult(
  proposal: StoreListingProposal,
  packageName: string,
  editId: string | null,
  committed: boolean,
  operations: readonly PublicationOperation[],
  listings: readonly z.infer<typeof ListingSchema>[],
): GooglePlayPublicationResult {
  return GooglePlayPublicationResultSchema.parse({
    provider: "google-play-mcp",
    observedAt: new Date().toISOString(),
    kind: "metadata_publication",
    proposalId: proposal.id,
    proposalContentSha256: proposal.targetContentSha256,
    packageName,
    editId,
    committed,
    operations,
    resultingListings: listings.map((listing) => ({
      language: listing.language,
      title: listing.title,
      shortDescription: listing.shortDescription ?? null,
      fullDescription: listing.fullDescription ?? null,
      video: listing.video ?? null,
    })),
  });
}

function reconciliation(error: unknown): GooglePlayMcpError {
  if (
    error instanceof GooglePlayMcpError &&
    error.kind === "reconciliation_required"
  )
    return error;
  return new GooglePlayMcpError(
    "Google Play publication outcome requires reconciliation",
    "reconciliation_required",
    false,
    { cause: error },
  );
}

function normalizeMcpError(error: unknown): GooglePlayMcpError {
  if (error instanceof GooglePlayMcpError) return error;
  if (error instanceof z.ZodError) {
    return new GooglePlayMcpError(
      "Google Play MCP response failed contract validation",
      "contract",
      false,
      { cause: error },
    );
  }
  if (error instanceof Error && /timeout|timed out/i.test(error.message)) {
    return new GooglePlayMcpError(
      "Google Play MCP request timed out",
      "timeout",
      true,
      { cause: error },
    );
  }
  return new GooglePlayMcpError(
    "Google Play MCP is unavailable",
    "unavailable",
    true,
    { cause: error },
  );
}
