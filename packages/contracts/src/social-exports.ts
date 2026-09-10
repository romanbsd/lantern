import { z } from "zod";
import { CampaignChannelSchema, CampaignStatusSchema } from "./campaigns.js";
import { IsoDateTimeSchema, RiskLevelSchema } from "./common.js";
import {
  ApplicationIdSchema,
  AssetIdSchema,
  CampaignDeliverableIdSchema,
  CampaignIdSchema,
  EvidenceIdSchema,
} from "./identifiers.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/** Stable, code-owned constraint-pack identity such as `instagram_feed`. */
export const SocialConstraintPackKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z][a-z0-9_]*$/);

export const SocialConstraintPackRefSchema = z
  .object({
    key: SocialConstraintPackKeySchema,
    revision: z.number().int().positive(),
  })
  .strict();
export type SocialConstraintPackRef = z.infer<
  typeof SocialConstraintPackRefSchema
>;

export const SocialMediaKindSchema = z.enum(["image", "video", "carousel"]);
export type SocialMediaKind = z.infer<typeof SocialMediaKindSchema>;

export const SocialMediaRoleSchema = z.enum(["primary", "supporting"]);
export type SocialMediaRole = z.infer<typeof SocialMediaRoleSchema>;

export const SocialChecklistItemKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z][a-z0-9_]*$/);

const MimeTypeSchema = z
  .string()
  .trim()
  .min(3)
  .max(120)
  .regex(/^[a-z][a-z0-9!#$&^_.+-]*\/[a-z0-9!#$&^_.+-]+$/);

/** Deterministic per-kind packaging rule owned by the constraint pack. */
export const SocialMediaKindRuleSchema = z
  .object({
    kind: SocialMediaKindSchema,
    mimeTypes: z.array(MimeTypeSchema).min(1).max(20),
    requiresDimensions: z.boolean(),
    requiresDuration: z.boolean(),
    minWidth: z.number().int().positive().max(20_000).nullable(),
    minHeight: z.number().int().positive().max(20_000).nullable(),
  })
  .strict();
export type SocialMediaKindRule = z.infer<typeof SocialMediaKindRuleSchema>;

export const SocialChecklistItemDefinitionSchema = z
  .object({
    key: SocialChecklistItemKeySchema,
    label: z.string().trim().min(1).max(300),
  })
  .strict();
export type SocialChecklistItemDefinition = z.infer<
  typeof SocialChecklistItemDefinitionSchema
>;

/**
 * A code-owned, versioned packaging constraint. It records what Lantern can
 * deterministically check for a platform placement; it is not a claim that
 * every live platform rule was verified.
 */
export const SocialConstraintPackSchema = z
  .object({
    key: SocialConstraintPackKeySchema,
    revision: z.number().int().positive(),
    platform: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[a-z][a-z0-9_]*$/),
    placement: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[a-z][a-z0-9_]*$/),
    maxPostLength: z.number().int().positive().max(100_000),
    maxAltTextLength: z.number().int().positive().max(10_000),
    maxThreadItems: z.number().int().min(0).max(100),
    maxMediaItems: z.number().int().min(0).max(50),
    maxHashtags: z.number().int().min(0).max(100),
    maxUrls: z.number().int().min(0).max(20),
    mediaKindRules: z.array(SocialMediaKindRuleSchema).min(1).max(10),
    altTextRequired: z.boolean(),
    altTextKinds: z.array(SocialMediaKindSchema).max(3),
    destinationRequired: z.boolean(),
    accountRefRequired: z.boolean(),
    linkPlacement: z.enum(["copy", "field"]),
    checklist: z.array(SocialChecklistItemDefinitionSchema).max(50),
    effectiveFrom: IsoDateTimeSchema,
    notes: z.string().trim().min(1).max(2_000),
  })
  .strict()
  .superRefine((pack, context) => {
    const kinds = pack.mediaKindRules.map((rule) => rule.kind);
    if (new Set(kinds).size !== kinds.length) {
      context.addIssue({
        code: "custom",
        path: ["mediaKindRules"],
        message: "Media kind rules must be unique per kind",
      });
    }
    for (const [index, rule] of pack.mediaKindRules.entries()) {
      if (new Set(rule.mimeTypes).size !== rule.mimeTypes.length) {
        context.addIssue({
          code: "custom",
          path: ["mediaKindRules", index, "mimeTypes"],
          message: "Media kind MIME types must be unique",
        });
      }
    }
    if (new Set(pack.altTextKinds).size !== pack.altTextKinds.length) {
      context.addIssue({
        code: "custom",
        path: ["altTextKinds"],
        message: "Alt-text kinds must be unique",
      });
    }
    for (const kind of pack.altTextKinds) {
      if (!kinds.includes(kind)) {
        context.addIssue({
          code: "custom",
          path: ["altTextKinds"],
          message: `Alt-text kind ${kind} has no media kind rule`,
        });
      }
    }
    const checklistKeys = pack.checklist.map((item) => item.key);
    if (new Set(checklistKeys).size !== checklistKeys.length) {
      context.addIssue({
        code: "custom",
        path: ["checklist"],
        message: "Checklist item keys must be unique",
      });
    }
  });
export type SocialConstraintPack = z.infer<typeof SocialConstraintPackSchema>;

/** Bounded, credential-free operator label such as `mycologist-instagram-main`. */
export const SocialAccountRefSchema = z
  .string()
  .trim()
  .min(3)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);

/** BCP-47-shaped locale tag, e.g. en-US or zh-Hant-TW. */
export const SocialLocaleSchema = z
  .string()
  .min(2)
  .max(35)
  .regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/);

const SocialLocalKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

export const SocialThreadItemSchema = z
  .object({
    key: SocialLocalKeySchema,
    text: z.string().min(1).max(20_000),
  })
  .strict();
export type SocialThreadItem = z.infer<typeof SocialThreadItemSchema>;

export const SocialMediaReferenceSchema = z
  .object({
    key: SocialLocalKeySchema,
    assetId: AssetIdSchema,
    assetRevisionId: z.uuid(),
    role: SocialMediaRoleSchema,
    kind: SocialMediaKindSchema,
    mimeType: MimeTypeSchema,
    checksumSha256: Sha256Schema,
    width: z.number().int().positive().max(20_000).nullable(),
    height: z.number().int().positive().max(20_000).nullable(),
    durationSeconds: z.number().positive().max(3_600).nullable(),
    altText: z.string().max(10_000).nullable(),
  })
  .strict();
export type SocialMediaReference = z.infer<typeof SocialMediaReferenceSchema>;

export const SocialDestinationUtmSchema = z
  .object({
    source: z.string().trim().min(1).max(100),
    medium: z.string().trim().min(1).max(100),
    campaign: z.string().trim().min(1).max(200),
    content: z.string().trim().min(1).max(200).nullable().default(null),
    term: z.string().trim().min(1).max(200).nullable().default(null),
  })
  .strict();
export type SocialDestinationUtm = z.infer<typeof SocialDestinationUtmSchema>;

export const SocialDestinationSchema = z
  .object({
    url: z.string().trim().min(1).max(2_048),
    utm: SocialDestinationUtmSchema,
  })
  .strict();
export type SocialDestination = z.infer<typeof SocialDestinationSchema>;

export const SocialChecklistStateSchema = z.enum(["completed", "waived"]);

export const SocialChecklistEntrySchema = z
  .object({
    key: SocialChecklistItemKeySchema,
    state: SocialChecklistStateSchema,
    reason: z.string().trim().min(1).max(1_000).nullable().default(null),
  })
  .strict();
export type SocialChecklistEntry = z.infer<typeof SocialChecklistEntrySchema>;

/**
 * `media` arrays carry only canonical IDs. Embedded bytes, base64 payloads, and
 * provider payloads are rejected by the strict schema plus the refinements
 * below.
 */
const EmbeddedMediaPattern = /(?:^|[\s("'])data:[a-z]+\/[a-z0-9.+-]+;base64,/i;

function addEmbeddedMediaIssue(
  value: string,
  path: (string | number)[],
  context: z.RefinementCtx,
): void {
  if (EmbeddedMediaPattern.test(value)) {
    context.addIssue({
      code: "custom",
      path,
      message: "Copy must not embed media bytes or base64 payloads",
    });
  }
}

/**
 * Operator-submitted package content. Everything here is content Lantern
 * packages verbatim; the validator never rewrites it.
 */
const SocialExportPackageRequestShape = z
  .object({
    requestId: z.uuid(),
    campaignId: CampaignIdSchema,
    campaignRevision: z.number().int().positive(),
    deliverableId: CampaignDeliverableIdSchema,
    deliverableRevision: z.number().int().positive(),
    constraintPack: SocialConstraintPackRefSchema,
    accountRef: SocialAccountRefSchema.nullable().default(null),
    locale: SocialLocaleSchema,
    copy: z.string().min(1).max(50_000),
    thread: z.array(SocialThreadItemSchema).max(100),
    media: z.array(SocialMediaReferenceSchema).max(50),
    destination: SocialDestinationSchema.nullable().default(null),
    scheduledAt: IsoDateTimeSchema.nullable().default(null),
    checklist: z.array(SocialChecklistEntrySchema).max(50),
    sourceEvidenceIds: z.array(EvidenceIdSchema).max(50),
  })
  .strict();

/** Parsed package content before the cross-field refinements run. */
type SocialExportPackageContent = z.infer<
  typeof SocialExportPackageRequestShape
>;

function refineSocialExportPackage(
  request: SocialExportPackageContent,
  context: z.RefinementCtx,
): void {
  {
    for (const [field, keys] of [
      ["thread", request.thread.map((item) => item.key)],
      ["media", request.media.map((item) => item.key)],
    ] as const) {
      if (new Set(keys).size !== keys.length) {
        context.addIssue({
          code: "custom",
          path: [field],
          message: `${field} keys must be unique`,
        });
      }
    }
    if (
      new Set(request.checklist.map((item) => item.key)).size !==
      request.checklist.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["checklist"],
        message: "Checklist keys must be unique",
      });
    }
    if (
      new Set(request.sourceEvidenceIds).size !==
      request.sourceEvidenceIds.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["sourceEvidenceIds"],
        message: "Source evidence IDs must be unique",
      });
    }
    addEmbeddedMediaIssue(request.copy, ["copy"], context);
    for (const [index, item] of request.thread.entries()) {
      addEmbeddedMediaIssue(item.text, ["thread", index, "text"], context);
    }
    for (const [index, item] of request.media.entries()) {
      if (item.altText !== null) {
        addEmbeddedMediaIssue(
          item.altText,
          ["media", index, "altText"],
          context,
        );
      }
    }
  }
}

export const SocialExportPackageRequestSchema =
  SocialExportPackageRequestShape.superRefine(refineSocialExportPackage);
export type SocialExportPackageRequest = z.infer<
  typeof SocialExportPackageRequestSchema
>;

/** Exact review/approval facts for one application-owned asset revision. */
export const SocialExportMediaContextSchema = z
  .object({
    assetId: AssetIdSchema,
    assetRevisionId: z.uuid(),
    contentSha256: Sha256Schema,
    risk: RiskLevelSchema,
    approvalStatus: z.enum(["pending", "approved", "rejected"]).nullable(),
    passingReviewers: z.number().int().min(0),
    requiredReviewers: z.number().int().min(1),
    modelReviewRequired: z.boolean(),
    passingModelReview: z.boolean(),
  })
  .strict();
export type SocialExportMediaContext = z.infer<
  typeof SocialExportMediaContextSchema
>;

/**
 * Hydrated authoritative state the validator compares against. It is resolved
 * from the canonical stores and is never accepted from a request body.
 */
export const SocialExportContextSchema = z
  .object({
    campaign: z
      .object({
        id: CampaignIdSchema,
        revision: z.number().int().positive(),
        status: CampaignStatusSchema,
        startsAt: IsoDateTimeSchema.nullable(),
        endsAt: IsoDateTimeSchema.nullable(),
      })
      .strict(),
    deliverable: z
      .object({
        id: CampaignDeliverableIdSchema,
        revision: z.number().int().positive(),
        channel: CampaignChannelSchema,
        dueAt: IsoDateTimeSchema.nullable(),
        scheduledAt: IsoDateTimeSchema.nullable(),
      })
      .strict(),
    media: z.array(SocialExportMediaContextSchema).max(50),
    knownSourceEvidenceIds: z.array(EvidenceIdSchema).max(50),
    supportedLocales: z.array(z.string().min(2).max(35)).max(50),
  })
  .strict();
export type SocialExportContext = z.infer<typeof SocialExportContextSchema>;

export const SocialExportPackageInputSchema =
  SocialExportPackageRequestShape.extend({
    context: SocialExportContextSchema,
  }).superRefine(refineSocialExportPackage);
export type SocialExportPackageInput = z.infer<
  typeof SocialExportPackageInputSchema
>;

export const SocialExportIssueCodeSchema = z.string().min(1).max(80);

export const SocialExportIssueSchema = z
  .object({
    code: SocialExportIssueCodeSchema,
    path: z
      .array(z.union([z.string().max(200), z.number().int().min(0)]))
      .max(20),
    message: z.string().min(1).max(500),
  })
  .strict();
export type SocialExportIssue = z.infer<typeof SocialExportIssueSchema>;

export const SocialExportValidationSchema = z
  .object({
    valid: z.boolean(),
    issues: z.array(SocialExportIssueSchema),
  })
  .strict();
export type SocialExportValidation = z.infer<
  typeof SocialExportValidationSchema
>;

export const SocialResolvedDestinationSchema = z
  .object({
    url: z.string().max(2_048),
    canonicalUrl: z.string().max(2_048),
    utm: SocialDestinationUtmSchema,
  })
  .strict();
export type SocialResolvedDestination = z.infer<
  typeof SocialResolvedDestinationSchema
>;

export const SocialExportPackageRevisionSchema = z
  .object({
    packageId: z.uuid(),
    applicationId: ApplicationIdSchema,
    revision: z.number().int().positive(),
    sha256: Sha256Schema,
    campaignId: CampaignIdSchema,
    campaignRevision: z.number().int().positive(),
    deliverableId: CampaignDeliverableIdSchema,
    deliverableRevision: z.number().int().positive(),
    constraintPack: z
      .object({
        key: SocialConstraintPackKeySchema,
        revision: z.number().int().positive(),
        platform: z.string().min(1),
        placement: z.string().min(1),
      })
      .strict(),
    accountRef: SocialAccountRefSchema.nullable(),
    locale: SocialLocaleSchema,
    copy: z.string(),
    thread: z.array(SocialThreadItemSchema),
    media: z.array(SocialMediaReferenceSchema),
    destination: SocialResolvedDestinationSchema.nullable(),
    scheduledAt: IsoDateTimeSchema.nullable(),
    checklist: z.array(SocialChecklistEntrySchema),
    sourceEvidenceIds: z.array(EvidenceIdSchema),
    createdBy: z.string().min(1).max(200),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type SocialExportPackageRevision = z.infer<
  typeof SocialExportPackageRevisionSchema
>;

export const SocialExportPackageSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    campaignId: CampaignIdSchema,
    deliverableId: CampaignDeliverableIdSchema,
    revision: z.number().int().positive(),
    sha256: Sha256Schema,
    createdBy: z.string().min(1).max(200),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type SocialExportPackage = z.infer<typeof SocialExportPackageSchema>;

export const SocialExportBundleSchema = z
  .object({
    exportFormat: z.literal("lantern.social_export"),
    exportVersion: z.literal("1.0.0"),
    applicationId: ApplicationIdSchema,
    packageId: z.uuid(),
    revision: z.number().int().positive(),
    packageSha256: Sha256Schema,
    campaignId: CampaignIdSchema,
    campaignRevision: z.number().int().positive(),
    deliverableId: CampaignDeliverableIdSchema,
    deliverableRevision: z.number().int().positive(),
    constraintPack: SocialExportPackageRevisionSchema.shape.constraintPack,
    accountRef: SocialAccountRefSchema.nullable(),
    locale: SocialLocaleSchema,
    copy: z.string(),
    thread: z.array(SocialThreadItemSchema),
    media: z.array(SocialMediaReferenceSchema),
    destination: SocialResolvedDestinationSchema.nullable(),
    scheduledAt: IsoDateTimeSchema.nullable(),
    checklist: z.array(SocialChecklistEntrySchema),
    sourceEvidenceIds: z.array(EvidenceIdSchema),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type SocialExportBundle = z.infer<typeof SocialExportBundleSchema>;

export const SocialManualPublicationRequestSchema = z
  .object({
    requestId: z.uuid(),
    packageSha256: Sha256Schema,
    remoteUrl: z.string().trim().min(1).max(2_048),
    publishedAt: IsoDateTimeSchema,
    remotePostId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9._:-]+$/)
      .nullable()
      .default(null),
  })
  .strict();
export type SocialManualPublicationRequest = z.infer<
  typeof SocialManualPublicationRequestSchema
>;

export const SocialManualPublicationSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    packageId: z.uuid(),
    revision: z.number().int().positive(),
    packageSha256: Sha256Schema,
    remoteUrl: z.string().max(2_048),
    publishedAt: IsoDateTimeSchema,
    remotePostId: z.string().max(200).nullable(),
    evidenceId: EvidenceIdSchema,
    requestId: z.uuid(),
    archivedBy: z.string().min(1).max(200),
    archivedAt: IsoDateTimeSchema,
  })
  .strict();
export type SocialManualPublication = z.infer<
  typeof SocialManualPublicationSchema
>;

export const SOCIAL_MANUAL_PUBLICATION_SOURCE = "social:manual_publication";
