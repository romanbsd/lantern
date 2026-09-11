import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";
import { SocialExportPackageRevisionSchema } from "./social-exports.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const mastodonProvider = "mastodon";
export const mastodonPublicationCapability =
  "social.publication.publish.mastodon";
export const mastodonAccountsReadScope = "read:accounts";
export const mastodonStatusesReadScope = "read:statuses";
export const mastodonMediaWriteScope = "write:media";
export const mastodonStatusesWriteScope = "write:statuses";
// ponytail: Mastodon has no versioned SDK/binary to pin like the stdio MCP
// adapters do. This is a manually bumped marker for the request/response
// mapping this adapter implements; bump it when that mapping changes.
export const mastodonAdapterRevision = "mastodon@1.0.0";

export const MastodonAccountIdentitySchema = z
  .string()
  .regex(/^mastodon:\/\/[a-z0-9.-]+\/accounts\/[0-9]+$/);

export function mastodonAccountIdentity(
  host: string,
  accountId: string,
): string {
  return `mastodon://${host}/accounts/${accountId}`;
}

export function parseMastodonAccountIdentity(identity: string): {
  host: string;
  accountId: string;
} {
  const match = /^mastodon:\/\/([a-z0-9.-]+)\/accounts\/([0-9]+)$/.exec(
    identity,
  );
  if (!match?.[1] || !match[2]) {
    throw new Error(`Invalid Mastodon account identity: ${identity}`);
  }
  return { host: match[1], accountId: match[2] };
}

export const SocialPublicationProposalInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    packageId: z.uuid(),
    revision: z.number().int().positive(),
    scheduledAt: IsoDateTimeSchema.nullable().default(null),
    requestId: IdempotencyKeySchema,
  })
  .strict();
export type SocialPublicationProposalInput = z.infer<
  typeof SocialPublicationProposalInputSchema
>;

/**
 * Frozen external-action request payload. `revision` is the exact,
 * immutable package-revision content pinned at propose time; execution
 * re-validates it against the authoritative store before publishing.
 *
 * ponytail: `revision.media` must be empty. Creative-asset bytes have no
 * resolvable storage/URL seam in this codebase yet (checked: no
 * storageKey/objectKey/downloadUrl-shaped field exists for assets), so this
 * canary publishes text/link-only content. Add media upload support when an
 * asset-byte-storage seam exists to feed `MastodonClient.uploadMedia`.
 */
export const SocialPublicationActionRequestSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    accountIdentity: MastodonAccountIdentitySchema,
    packageId: z.uuid(),
    revision: SocialExportPackageRevisionSchema,
    revisionSha256: Sha256Schema,
    scheduledAt: IsoDateTimeSchema.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.revision.sha256 !== value.revisionSha256) {
      context.addIssue({
        code: "custom",
        path: ["revisionSha256"],
        message: "revisionSha256 must match the pinned revision digest",
      });
    }
    if (value.revision.packageId !== value.packageId) {
      context.addIssue({
        code: "custom",
        path: ["packageId"],
        message: "packageId must match the pinned revision",
      });
    }
    if (value.revision.media.length > 0) {
      context.addIssue({
        code: "custom",
        path: ["revision", "media"],
        message:
          "Official Mastodon publication does not yet support media attachments",
      });
    }
    if (value.revision.thread.length > 0) {
      context.addIssue({
        code: "custom",
        path: ["revision", "thread"],
        message:
          "Official Mastodon publication does not yet support threaded replies",
      });
    }
    if (value.revision.constraintPack.platform !== mastodonProvider) {
      context.addIssue({
        code: "custom",
        path: ["revision", "constraintPack", "platform"],
        message:
          "Official Mastodon publication requires a Mastodon constraint pack",
      });
    }
  });
export type SocialPublicationActionRequest = z.infer<
  typeof SocialPublicationActionRequestSchema
>;

export const MastodonPublicationResultSchema = z
  .object({
    provider: z.literal(mastodonProvider),
    adapterRevision: z.literal(mastodonAdapterRevision),
    observedAt: IsoDateTimeSchema,
    kind: z.literal("status_publication"),
    packageId: z.uuid(),
    revision: z.number().int().positive(),
    revisionSha256: Sha256Schema,
    accountIdentity: MastodonAccountIdentitySchema,
    statusId: z.string().min(1).max(200),
    statusUrl: z.string().min(1).max(2_048),
    permalink: z.string().min(1).max(2_048).nullable(),
    contentDigestSha256: Sha256Schema,
    recoveredViaReconciliation: z.boolean(),
  })
  .strict();
export type MastodonPublicationResult = z.infer<
  typeof MastodonPublicationResultSchema
>;

export const SocialPublicationEvidenceContentSchema =
  MastodonPublicationResultSchema.and(
    z
      .object({
        schemaVersion: z.literal("1.0.0"),
        epistemicStatus: z.literal("source_claim"),
        captureMethod: z.literal("mastodon_rest_api"),
        untrusted: z.literal(true),
      })
      .strict(),
  );

export const SOCIAL_OFFICIAL_PUBLICATION_SOURCE = "social:official_publication";
