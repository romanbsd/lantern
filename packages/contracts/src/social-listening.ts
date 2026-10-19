import { z } from "zod";
import {
  ApplicationIdSchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";
import {
  MastodonAccountIdentitySchema,
  mastodonProvider,
} from "./social-publisher.js";

export const mastodonMentionCollectionCapability =
  "evidence.collect.social_listening.mastodon_mentions";
export const mastodonNotificationsReadScope = "read:notifications";

/**
 * ponytail: Mastodon's notifications API returns four public visibility
 * levels (see https://docs.joinmastodon.org/entities/Status/#visibility).
 * Only "public" is accepted; the rest are rejected deterministically by the
 * collector so private/direct mentions are never persisted.
 */
export const MastodonMentionVisibilitySchema = z.enum([
  "public",
  "unlisted",
  "private",
  "direct",
]);
export type MastodonMentionVisibility = z.infer<
  typeof MastodonMentionVisibilitySchema
>;

export const MastodonMentionCollectionInputSchema = z
  .object({
    provider: z.literal(mastodonProvider),
    connectionId: IntegrationConnectionIdSchema,
    expectedAccountIdentity: MastodonAccountIdentitySchema,
    pageSize: z.number().int().min(1).max(30).default(30),
    pageLimit: z.number().int().min(1).max(20).default(5),
    itemLimit: z.number().int().min(1).max(500).default(200),
    freshnessHours: z.number().int().min(1).max(168).default(24),
    sensitiveTerms: z
      .array(z.string().trim().min(2).max(100))
      .max(100)
      .default([]),
  })
  .strict();
export type MastodonMentionCollectionInput = z.infer<
  typeof MastodonMentionCollectionInputSchema
>;

/**
 * One raw mention notification as normalized off the wire. `notificationId`
 * (not the underlying status id) is the durable identity key: Mastodon's
 * notifications poll has no delete signal, so a later page returning this
 * same notificationId with `status: null` is the data-supported deletion
 * tombstone (see docs/mastodon-mention-collector.md).
 */
export const MastodonMentionSensorItemSchema = z
  .object({
    notificationId: z.string().min(1).max(200),
    statusId: z.string().min(1).max(200).nullable(),
    inReplyToId: z.string().min(1).max(200).nullable(),
    visibility: MastodonMentionVisibilitySchema.nullable(),
    sourceUrl: z.string().min(1).max(2_048).nullable(),
    authorHandle: z.string().min(1).max(400).nullable(),
    authorAccountId: z.string().min(1).max(200).nullable(),
    text: z.string().max(20_000).nullable(),
    createdAt: z.iso.datetime(),
    editedAt: z.iso.datetime().nullable(),
    deleted: z.boolean(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.deleted &&
      (value.statusId !== null ||
        value.sourceUrl !== null ||
        value.text !== null)
    ) {
      context.addIssue({
        code: "custom",
        message: "Deleted mention items must be content-free tombstones",
      });
    }
    if (!value.deleted && value.statusId === null) {
      context.addIssue({
        code: "custom",
        path: ["statusId"],
        message: "Non-deleted mention items must carry a status id",
      });
    }
  });
export type MastodonMentionSensorItem = z.infer<
  typeof MastodonMentionSensorItemSchema
>;

export const MastodonMentionPageSchema = z
  .object({
    provider: z.literal(mastodonProvider),
    accountIdentity: MastodonAccountIdentitySchema,
    items: MastodonMentionSensorItemSchema.array().max(30),
    nextCursor: z.string().min(1).max(200).nullable(),
    responseSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type MastodonMentionPage = z.infer<typeof MastodonMentionPageSchema>;

export const SocialListeningEscalationSchema = z
  .object({
    crisis: z.boolean(),
    privacy: z.boolean(),
    security: z.boolean(),
  })
  .strict();
export type SocialListeningEscalation = z.infer<
  typeof SocialListeningEscalationSchema
>;

export const MastodonMentionEvidenceContentSchema = z
  .object({
    kind: z.literal("social_listening_mention"),
    schemaVersion: z.literal("1.0.0"),
    provider: z.literal(mastodonProvider),
    externalKeySha256: z.string().regex(/^[a-f0-9]{64}$/),
    lifecycle: z.enum(["active", "deleted"]),
    visibility: MastodonMentionVisibilitySchema.nullable(),
    sourceUrl: z.string().min(1).max(2_048).nullable(),
    remoteId: z.string().min(1).max(200).nullable(),
    threadId: z.string().min(1).max(200).nullable(),
    authorHandle: z.string().min(1).max(400).nullable(),
    text: z.string().max(4_000).nullable(),
    escalation: SocialListeningEscalationSchema,
    untrusted: z.literal(true),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.lifecycle !== "active" &&
      (value.visibility !== null ||
        value.sourceUrl !== null ||
        value.remoteId !== null ||
        value.threadId !== null ||
        value.authorHandle !== null ||
        value.text !== null)
    ) {
      context.addIssue({
        code: "custom",
        message: "Inactive mention evidence must be content-free",
      });
    }
  });
export type MastodonMentionEvidenceContent = z.infer<
  typeof MastodonMentionEvidenceContentSchema
>;

export const SocialListeningOperatorMentionContentSchema = z
  .object({
    kind: z.literal("social_listening_mention"),
    schemaVersion: z.literal("1.0.0"),
    provider: z.literal(mastodonProvider),
    lifecycle: z.literal("active"),
    visibility: z.literal("public"),
    sourceUrl: z.string().min(1).max(2_048).nullable(),
    remoteId: z.string().min(1).max(200).nullable(),
    threadId: z.string().min(1).max(200).nullable(),
    authorHandle: z.string().min(1).max(400).nullable(),
    text: z.string().max(4_000).nullable(),
    escalation: SocialListeningEscalationSchema,
    untrusted: z.literal(true),
  })
  .strict();
export type SocialListeningOperatorMentionContent = z.infer<
  typeof SocialListeningOperatorMentionContentSchema
>;

export const SocialListeningOperatorMentionSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    evidenceId: z.uuid(),
    sourceUpdatedAt: z.iso.datetime(),
    firstSeenAt: z.iso.datetime(),
    lastSeenAt: z.iso.datetime(),
    lifecycle: z.literal("active"),
    content: SocialListeningOperatorMentionContentSchema,
  })
  .strict();
export type SocialListeningOperatorMention = z.infer<
  typeof SocialListeningOperatorMentionSchema
>;

export const SOCIAL_LISTENING_MASTODON_MENTION_SOURCE =
  "social_listening:mastodon_mention";
