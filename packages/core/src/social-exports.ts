import {
  SocialConstraintPackSchema,
  SocialExportBundleSchema,
  SocialExportValidationSchema,
  type SocialConstraintPack,
  type SocialDestination,
  type SocialExportBundle,
  type SocialExportIssue,
  type SocialExportPackageInput,
  type SocialExportPackageRevision,
  type SocialExportValidation,
  type SocialMediaReference,
  type SocialResolvedDestination,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

export const SOCIAL_EXPORT_DIGEST_VERSION = "1";

/**
 * Code-owned packaging constraints. These are deterministic checks Lantern can
 * prove, not claims that every live platform rule was verified. A correction is
 * a new reviewed revision; existing package revisions keep the revision they
 * were built against.
 */
const PACK_DEFINITIONS = [
  {
    key: "generic_post",
    revision: 1,
    platform: "generic",
    placement: "post",
    maxPostLength: 5_000,
    maxAltTextLength: 1_000,
    maxThreadItems: 10,
    maxMediaItems: 10,
    maxHashtags: 30,
    maxUrls: 5,
    mediaKindRules: [
      {
        kind: "image",
        mimeTypes: ["image/jpeg", "image/png", "image/webp"],
        requiresDimensions: true,
        requiresDuration: false,
        minWidth: 320,
        minHeight: 320,
      },
      {
        kind: "video",
        mimeTypes: ["video/mp4"],
        requiresDimensions: true,
        requiresDuration: true,
        minWidth: 320,
        minHeight: 320,
      },
      {
        kind: "carousel",
        mimeTypes: ["image/jpeg", "image/png"],
        requiresDimensions: true,
        requiresDuration: false,
        minWidth: 320,
        minHeight: 320,
      },
    ],
    altTextRequired: true,
    altTextKinds: ["image", "carousel"],
    destinationRequired: false,
    accountRefRequired: false,
    linkPlacement: "copy",
    checklist: [
      { key: "brand_voice_reviewed", label: "Brand voice reviewed" },
      { key: "claims_substantiated", label: "Product claims substantiated" },
      { key: "accessibility_checked", label: "Accessibility text checked" },
    ],
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    notes:
      "Channel-neutral packaging baseline. Use a platform pack when one exists.",
  },
  {
    key: "instagram_feed",
    revision: 1,
    platform: "instagram",
    placement: "feed",
    maxPostLength: 2_200,
    maxAltTextLength: 1_000,
    maxThreadItems: 0,
    maxMediaItems: 10,
    maxHashtags: 30,
    maxUrls: 1,
    mediaKindRules: [
      {
        kind: "image",
        mimeTypes: ["image/jpeg", "image/png"],
        requiresDimensions: true,
        requiresDuration: false,
        minWidth: 320,
        minHeight: 320,
      },
      {
        kind: "video",
        mimeTypes: ["video/mp4"],
        requiresDimensions: true,
        requiresDuration: true,
        minWidth: 320,
        minHeight: 320,
      },
      {
        kind: "carousel",
        mimeTypes: ["image/jpeg", "image/png"],
        requiresDimensions: true,
        requiresDuration: false,
        minWidth: 320,
        minHeight: 320,
      },
    ],
    altTextRequired: true,
    altTextKinds: ["image", "carousel"],
    destinationRequired: false,
    accountRefRequired: true,
    linkPlacement: "copy",
    checklist: [
      { key: "hashtags_reviewed", label: "Hashtags reviewed" },
      { key: "alt_text_written", label: "Alt text written for every image" },
      { key: "rights_cleared", label: "Media rights cleared" },
    ],
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    notes:
      "Feed placement packaging only. Link destinations travel in the caption.",
  },
  {
    key: "linkedin_post",
    revision: 1,
    platform: "linkedin",
    placement: "post",
    maxPostLength: 3_000,
    maxAltTextLength: 250,
    maxThreadItems: 5,
    maxMediaItems: 9,
    maxHashtags: 5,
    maxUrls: 3,
    mediaKindRules: [
      {
        kind: "image",
        mimeTypes: ["image/jpeg", "image/png"],
        requiresDimensions: true,
        requiresDuration: false,
        minWidth: 400,
        minHeight: 400,
      },
      {
        kind: "video",
        mimeTypes: ["video/mp4"],
        requiresDimensions: true,
        requiresDuration: true,
        minWidth: 400,
        minHeight: 400,
      },
    ],
    altTextRequired: true,
    altTextKinds: ["image"],
    destinationRequired: true,
    accountRefRequired: true,
    linkPlacement: "field",
    checklist: [
      { key: "destination_link_verified", label: "Destination link verified" },
      { key: "claims_substantiated", label: "Product claims substantiated" },
      { key: "media_rights_cleared", label: "Media rights cleared" },
    ],
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    notes: "Post placement packaging with an explicit destination field.",
  },
  {
    key: "mastodon_post",
    revision: 1,
    platform: "mastodon",
    placement: "status",
    maxPostLength: 500,
    maxAltTextLength: 1_500,
    maxThreadItems: 0,
    maxMediaItems: 4,
    maxHashtags: 10,
    maxUrls: 3,
    mediaKindRules: [
      {
        kind: "image",
        mimeTypes: ["image/jpeg", "image/png", "image/webp"],
        requiresDimensions: true,
        requiresDuration: false,
        minWidth: 320,
        minHeight: 320,
      },
      {
        kind: "video",
        mimeTypes: ["video/mp4"],
        requiresDimensions: true,
        requiresDuration: true,
        minWidth: 320,
        minHeight: 320,
      },
    ],
    altTextRequired: true,
    altTextKinds: ["image"],
    destinationRequired: false,
    accountRefRequired: true,
    linkPlacement: "copy",
    checklist: [
      { key: "copy_within_limit", label: "Copy is within the server limit" },
      { key: "brand_voice_reviewed", label: "Brand voice reviewed" },
    ],
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    notes:
      "Single-status packaging. Official publication does not yet support threads or media.",
  },
  {
    key: "x_post",
    revision: 1,
    platform: "x",
    placement: "post",
    maxPostLength: 280,
    maxAltTextLength: 1_000,
    maxThreadItems: 25,
    maxMediaItems: 4,
    maxHashtags: 10,
    maxUrls: 1,
    mediaKindRules: [
      {
        kind: "image",
        mimeTypes: ["image/jpeg", "image/png", "image/webp"],
        requiresDimensions: true,
        requiresDuration: false,
        minWidth: 320,
        minHeight: 320,
      },
      {
        kind: "video",
        mimeTypes: ["video/mp4"],
        requiresDimensions: true,
        requiresDuration: true,
        minWidth: 320,
        minHeight: 320,
      },
    ],
    altTextRequired: true,
    altTextKinds: ["image"],
    destinationRequired: false,
    accountRefRequired: true,
    linkPlacement: "copy",
    checklist: [
      { key: "copy_within_limit", label: "Every item is within the limit" },
      { key: "thread_order_reviewed", label: "Thread order reviewed" },
    ],
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    notes: "Post and thread packaging. Destination links travel in the copy.",
  },
] as const;

export const SOCIAL_CONSTRAINT_PACKS: readonly SocialConstraintPack[] =
  PACK_DEFINITIONS.map((pack) => SocialConstraintPackSchema.parse(pack));

/**
 * Resolve an exact registered revision. Unknown or superseded revisions return
 * null so callers never silently fall back to the latest pack.
 */
export function socialConstraintPack(
  key: string,
  revision: number,
): SocialConstraintPack | null {
  return (
    SOCIAL_CONSTRAINT_PACKS.find(
      (pack) => pack.key === key && pack.revision === revision,
    ) ?? null
  );
}

const SecretQueryKeyPattern =
  /(^|[_-])(token|secret|password|passwd|auth|authorization|bearer|apikey|api_key|access_key|private_key|sig|signature|session|sessionid|sid|code|credential|credentials|oauth)([_-]|$)/i;
const SecretValuePatterns = [
  /^Bearer\s/i,
  /^eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+\.?/,
  /^(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}$/,
  /^xox[abprs]-[A-Za-z0-9-]{8,}$/,
  /^(?:ghp|gho|ghs|ghr|github_pat)_[A-Za-z0-9_]{8,}$/,
  /^AKIA[0-9A-Z]{12,}$/,
];

export function isSecretLike(value: string): boolean {
  return SecretValuePatterns.some((pattern) => pattern.test(value));
}

function isSecretLikeQuery(name: string, value: string): boolean {
  if (SecretQueryKeyPattern.test(name)) return true;
  return isSecretLike(value);
}

function issue(
  code: string,
  path: readonly (string | number)[],
  message: string,
): SocialExportIssue {
  return { code, path: [...path], message };
}

/**
 * Deterministic HTTPS destination rules shared by package destinations and
 * manual-publication remote URLs. Credentials, fragments, non-HTTPS schemes,
 * embedded UTM fields, and secret-like query values are rejected.
 */
export function socialUrlIssues(
  rawUrl: string,
  path: readonly (string | number)[] = [],
  allowUtm = false,
): readonly SocialExportIssue[] {
  const issues: SocialExportIssue[] = [];
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return [issue("url_invalid", path, "URL is not absolute and valid")];
  }
  if (url.protocol !== "https:") {
    issues.push(issue("url_not_https", path, "URL must use HTTPS"));
  }
  if (url.username || url.password) {
    issues.push(
      issue("url_has_credentials", path, "URL must not contain credentials"),
    );
  }
  if (url.hash) {
    issues.push(
      issue("url_has_fragment", path, "URL must not contain a fragment"),
    );
  }
  if (!url.hostname) {
    issues.push(issue("url_missing_host", path, "URL must include a host"));
  }
  for (const [name, value] of url.searchParams) {
    if (!allowUtm && name.toLowerCase().startsWith("utm_")) {
      issues.push(
        issue(
          "url_embedded_utm",
          path,
          "URL must not embed tracking fields; supply UTM fields separately",
        ),
      );
    }
    if (isSecretLikeQuery(name, value)) {
      issues.push(
        issue(
          "url_secret_query_parameter",
          path,
          `URL query parameter ${name} looks like a credential`,
        ),
      );
    }
  }
  return issues;
}

/**
 * Build the canonical destination URL from the structured base URL and UTM
 * fields. Non-tracking query parameters are preserved; every parameter is
 * emitted in deterministic key order.
 */
export function buildSocialCanonicalDestinationUrl(
  destination: SocialDestination,
): string {
  const url = new URL(destination.url);
  const entries: Array<[string, string]> = [...url.searchParams.entries()];
  for (const [key, value] of [
    ["utm_source", destination.utm.source],
    ["utm_medium", destination.utm.medium],
    ["utm_campaign", destination.utm.campaign],
    ["utm_content", destination.utm.content],
    ["utm_term", destination.utm.term],
  ] as const) {
    if (value !== null) entries.push([key, value]);
  }
  entries.sort((left, right) =>
    left[0] === right[0] ? 0 : left[0] < right[0] ? -1 : 1,
  );
  const params = new URLSearchParams();
  for (const [key, value] of entries) params.append(key, value);
  url.search = params.toString();
  url.hash = "";
  return url.toString();
}

export function resolveSocialDestination(
  destination: SocialDestination,
): SocialResolvedDestination {
  return {
    url: destination.url,
    canonicalUrl: buildSocialCanonicalDestinationUrl(destination),
    utm: destination.utm,
  };
}

/** Unicode code-point length, not UTF-16 storage length. */
export function socialCodePointLength(value: string): number {
  return Array.from(value).length;
}

/**
 * Shared by package-creation validation and publish-time proposal checks so
 * a schedule can never reach the provider outside the campaign window it was
 * approved against, regardless of which entry point supplied it.
 */
export function socialScheduleOutsideCampaignWindow(
  scheduledAt: string,
  campaign: { startsAt: string | null; endsAt: string | null },
): boolean {
  const scheduled = Date.parse(scheduledAt);
  return (
    (campaign.startsAt !== null && scheduled < Date.parse(campaign.startsAt)) ||
    (campaign.endsAt !== null && scheduled > Date.parse(campaign.endsAt))
  );
}

/** See socialScheduleOutsideCampaignWindow. */
export function socialScheduleBeforeDeliverableDue(
  scheduledAt: string,
  deliverable: { dueAt: string | null },
): boolean {
  return (
    deliverable.dueAt !== null &&
    Date.parse(scheduledAt) < Date.parse(deliverable.dueAt)
  );
}

const HashtagPattern = /(?:^|[^\p{L}\p{N}_])#([\p{L}\p{N}_]+)/gu;
const UrlPattern = /https?:\/\/\S+/gi;

function countMatches(value: string, pattern: RegExp): number {
  return [...value.matchAll(pattern)].length;
}

function destinationIssues(
  destination: SocialDestination,
  path: readonly (string | number)[],
): readonly SocialExportIssue[] {
  return socialUrlIssues(destination.url, [...path, "url"], false).map(
    (item) => ({
      ...item,
      code: `destination_${item.code}`,
    }),
  );
}

function mediaIssues(
  media: SocialMediaReference,
  pack: SocialConstraintPack,
  index: number,
): readonly SocialExportIssue[] {
  const path = ["media", index];
  const issues: SocialExportIssue[] = [];
  const rule = pack.mediaKindRules.find((item) => item.kind === media.kind);
  if (!rule) {
    issues.push(
      issue(
        "media_kind_not_allowed",
        [...path, "kind"],
        `Media kind ${media.kind} is not allowed by ${pack.key}@${String(pack.revision)}`,
      ),
    );
  } else {
    if (!rule.mimeTypes.includes(media.mimeType)) {
      issues.push(
        issue(
          "media_mime_type_not_allowed",
          [...path, "mimeType"],
          `${media.mimeType} is not an allowed ${media.kind} type`,
        ),
      );
    }
    if (
      rule.requiresDimensions &&
      (media.width === null || media.height === null)
    ) {
      issues.push(
        issue(
          "media_dimensions_required",
          [...path, "width"],
          "Media dimensions are required for this kind",
        ),
      );
    } else if (media.width !== null && media.height !== null) {
      if (
        (rule.minWidth !== null && media.width < rule.minWidth) ||
        (rule.minHeight !== null && media.height < rule.minHeight)
      ) {
        issues.push(
          issue(
            "media_dimensions_too_small",
            [...path, "width"],
            `Media must be at least ${String(rule.minWidth ?? 0)}x${String(rule.minHeight ?? 0)}`,
          ),
        );
      }
    }
    if (rule.requiresDuration && media.durationSeconds === null) {
      issues.push(
        issue(
          "media_duration_required",
          [...path, "durationSeconds"],
          "Media duration is required for this kind",
        ),
      );
    }
  }

  const altTextSupported = pack.altTextKinds.includes(media.kind);
  if (pack.altTextRequired && altTextSupported) {
    if (media.altText === null || media.altText.trim() === "") {
      issues.push(
        issue(
          "media_alt_text_required",
          [...path, "altText"],
          "Alt text is required for this media kind",
        ),
      );
    }
  } else if (media.altText !== null && !altTextSupported) {
    issues.push(
      issue(
        "media_alt_text_not_supported",
        [...path, "altText"],
        `Alt text is not supported for ${media.kind} media`,
      ),
    );
  }
  if (
    media.altText !== null &&
    socialCodePointLength(media.altText) > pack.maxAltTextLength
  ) {
    issues.push(
      issue(
        "media_alt_text_too_long",
        [...path, "altText"],
        `Alt text exceeds ${String(pack.maxAltTextLength)} characters`,
      ),
    );
  }
  return issues;
}

function comparePathValue(
  left: string | number,
  right: string | number,
): number {
  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }
  if (typeof left === "string" && typeof right === "string") {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  // Numbers sort before strings so ["checklist", 2] precedes
  // ["checklist", "claims_substantiated"] deterministically.
  return typeof left === "number" ? -1 : 1;
}

function comparePath(
  left: readonly (string | number)[],
  right: readonly (string | number)[],
): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const leftValue = left[index];
    const rightValue = right[index];
    if (leftValue === undefined || rightValue === undefined) break;
    const compared = comparePathValue(leftValue, rightValue);
    if (compared !== 0) return compared;
  }
  return left.length - right.length;
}

/** Deterministic issue ordering for the public validation result. */
export function compareSocialExportIssues(
  left: SocialExportIssue,
  right: SocialExportIssue,
): number {
  if (left.code !== right.code) return left.code < right.code ? -1 : 1;
  const leftPath = JSON.stringify(left.path);
  const rightPath = JSON.stringify(right.path);
  if (leftPath !== rightPath) return comparePath(left.path, right.path);
  return left.message < right.message
    ? -1
    : left.message > right.message
      ? 1
      : 0;
}

function sortIssues(issues: readonly SocialExportIssue[]): SocialExportIssue[] {
  return [...issues].sort(compareSocialExportIssues);
}

function localeSupported(
  locale: string,
  supported: readonly string[],
): boolean {
  const normalized = locale.toLowerCase();
  return supported.some((tag) => tag.toLowerCase() === normalized);
}

/**
 * Validate a resolved package without rewriting operator content. Every issue
 * is returned in stable code/path order; nothing is truncated, dropped, or
 * reinterpreted.
 */
export function validateSocialExportPackage(
  input: SocialExportPackageInput,
  constraintPack: SocialConstraintPack,
): SocialExportValidation {
  const issues: SocialExportIssue[] = [];
  const { context } = input;

  if (input.campaignId !== context.campaign.id) {
    issues.push(
      issue(
        "campaign_scope_mismatch",
        ["campaignId"],
        "Campaign is outside the requested package scope",
      ),
    );
  }
  if (input.campaignRevision !== context.campaign.revision) {
    issues.push(
      issue(
        "campaign_revision_stale",
        ["campaignRevision"],
        "Campaign revision changed before packaging",
      ),
    );
  }
  if (input.deliverableId !== context.deliverable.id) {
    issues.push(
      issue(
        "deliverable_scope_mismatch",
        ["deliverableId"],
        "Deliverable is outside the requested package scope",
      ),
    );
  }
  if (input.deliverableRevision !== context.deliverable.revision) {
    issues.push(
      issue(
        "deliverable_revision_stale",
        ["deliverableRevision"],
        "Deliverable revision changed before packaging",
      ),
    );
  }
  if (context.deliverable.channel !== "social") {
    issues.push(
      issue(
        "deliverable_channel_not_social",
        ["deliverableId"],
        "Social export packages require a social deliverable",
      ),
    );
  }
  if (
    context.campaign.status !== "draft" &&
    context.campaign.status !== "active"
  ) {
    issues.push(
      issue(
        "campaign_status_not_exportable",
        ["campaignId"],
        `Campaign status ${context.campaign.status} cannot produce an export package`,
      ),
    );
  }

  const copyLength = socialCodePointLength(input.copy);
  if (input.copy.trim() === "") {
    issues.push(issue("copy_empty", ["copy"], "Copy must not be empty"));
  }
  if (copyLength > constraintPack.maxPostLength) {
    issues.push(
      issue(
        "copy_too_long",
        ["copy"],
        `Copy exceeds ${String(constraintPack.maxPostLength)} characters`,
      ),
    );
  }

  const copyHashtags = countMatches(input.copy, HashtagPattern);
  const threadHashtags = input.thread.reduce(
    (total, item) => total + countMatches(item.text, HashtagPattern),
    0,
  );
  const hashtags = copyHashtags + threadHashtags;
  if (hashtags > constraintPack.maxHashtags) {
    issues.push(
      issue(
        "copy_hashtag_count",
        ["copy"],
        `Package uses ${String(hashtags)} hashtags; the limit is ${String(constraintPack.maxHashtags)}`,
      ),
    );
  }
  const copyUrls = countMatches(input.copy, UrlPattern);
  const threadUrls = input.thread.reduce(
    (total, item) => total + countMatches(item.text, UrlPattern),
    0,
  );
  const urls = copyUrls + threadUrls + (input.destination === null ? 0 : 1);
  if (urls > constraintPack.maxUrls) {
    issues.push(
      issue(
        "copy_url_count",
        ["copy"],
        `Package uses ${String(urls)} URLs; the limit is ${String(constraintPack.maxUrls)}`,
      ),
    );
  }

  if (input.thread.length > constraintPack.maxThreadItems) {
    issues.push(
      issue(
        constraintPack.maxThreadItems === 0
          ? "thread_not_allowed"
          : "thread_too_many",
        ["thread"],
        `Thread has ${String(input.thread.length)} items; the limit is ${String(constraintPack.maxThreadItems)}`,
      ),
    );
  }
  for (const [index, item] of input.thread.entries()) {
    if (item.text.trim() === "") {
      issues.push(
        issue(
          "thread_item_empty",
          ["thread", index, "text"],
          "Thread item must not be empty",
        ),
      );
    }
    if (socialCodePointLength(item.text) > constraintPack.maxPostLength) {
      issues.push(
        issue(
          "thread_item_too_long",
          ["thread", index, "text"],
          `Thread item exceeds ${String(constraintPack.maxPostLength)} characters`,
        ),
      );
    }
  }

  if (input.media.length > constraintPack.maxMediaItems) {
    issues.push(
      issue(
        "media_too_many",
        ["media"],
        `Package has ${String(input.media.length)} media items; the limit is ${String(constraintPack.maxMediaItems)}`,
      ),
    );
  }
  const contextMedia = new Map(
    context.media.map((item) => [item.assetRevisionId, item]),
  );
  for (const [index, item] of input.media.entries()) {
    issues.push(...mediaIssues(item, constraintPack, index));
    const resolved = contextMedia.get(item.assetRevisionId);
    if (resolved?.assetId !== item.assetId) {
      issues.push(
        issue(
          "media_asset_not_found",
          ["media", index, "assetRevisionId"],
          "Asset revision is not an application-owned reviewed asset",
        ),
      );
      continue;
    }
    if (resolved.contentSha256 !== item.checksumSha256) {
      issues.push(
        issue(
          "media_asset_checksum_mismatch",
          ["media", index, "checksumSha256"],
          "Checksum does not match the exact asset revision",
        ),
      );
    }
    const approved =
      resolved.approvalStatus === "approved" &&
      resolved.passingReviewers >= resolved.requiredReviewers &&
      (!resolved.modelReviewRequired || resolved.passingModelReview);
    if (!approved) {
      issues.push(
        issue(
          "media_asset_not_approved",
          ["media", index, "assetId"],
          "Asset revision has not passed the current content review policy",
        ),
      );
    }
  }

  if (input.destination === null) {
    if (
      constraintPack.destinationRequired ||
      constraintPack.linkPlacement === "field"
    ) {
      issues.push(
        issue(
          "destination_required",
          ["destination"],
          `${constraintPack.key}@${String(constraintPack.revision)} requires a destination`,
        ),
      );
    }
  } else {
    // linkPlacement only changes how a publisher renders a present
    // destination — "field" hands the platform a structured link
    // attachment, "copy" (e.g. Mastodon, which has no such field) embeds
    // the canonical UTM URL into the post body itself (see mastodonPublicationStatusText
    // in social-publisher-actions.ts). Neither placement makes a
    // destination invalid; rejecting it here would make canonical/UTM
    // attribution unreachable for every "copy"-placement platform.
    issues.push(...destinationIssues(input.destination, ["destination"]));
    for (const [fieldName, value] of [
      ["source", input.destination.utm.source],
      ["medium", input.destination.utm.medium],
      ["campaign", input.destination.utm.campaign],
      ["content", input.destination.utm.content],
      ["term", input.destination.utm.term],
    ] as const) {
      if (value !== null && isSecretLike(value)) {
        issues.push(
          issue(
            "destination_utm_secret_shaped",
            ["destination", "utm", fieldName],
            `UTM ${fieldName} must not look like a token or credential`,
          ),
        );
      }
    }
  }

  if (constraintPack.accountRefRequired && input.accountRef === null) {
    issues.push(
      issue(
        "account_ref_required",
        ["accountRef"],
        `${constraintPack.key}@${String(constraintPack.revision)} requires an account reference`,
      ),
    );
  }

  if (input.accountRef !== null && isSecretLike(input.accountRef)) {
    issues.push(
      issue(
        "account_ref_secret_shaped",
        ["accountRef"],
        "Account reference must not look like a token or credential",
      ),
    );
  }

  if (!localeSupported(input.locale, context.supportedLocales)) {
    issues.push(
      issue(
        "locale_not_supported",
        ["locale"],
        "Locale is not supported by the application",
      ),
    );
  }

  const checklistKeys = new Set(
    constraintPack.checklist.map((item) => item.key),
  );
  const submitted = new Map(input.checklist.map((item) => [item.key, item]));
  for (const definition of constraintPack.checklist) {
    if (!submitted.has(definition.key)) {
      issues.push(
        issue(
          "checklist_missing_item",
          ["checklist", definition.key],
          `Checklist item ${definition.key} is not addressed`,
        ),
      );
    }
  }
  for (const [index, item] of input.checklist.entries()) {
    if (!checklistKeys.has(item.key)) {
      issues.push(
        issue(
          "checklist_unknown_item",
          ["checklist", index, "key"],
          `Checklist item ${item.key} is not defined by the constraint pack`,
        ),
      );
    }
    if (item.state === "waived" && item.reason === null) {
      issues.push(
        issue(
          "checklist_waiver_reason_required",
          ["checklist", index, "reason"],
          "A waived checklist item requires a reason",
        ),
      );
    }
  }

  const scheduledInstant =
    input.scheduledAt === null ? null : Date.parse(input.scheduledAt);
  const calendarInstant =
    context.deliverable.scheduledAt === null
      ? null
      : Date.parse(context.deliverable.scheduledAt);
  if (scheduledInstant !== calendarInstant) {
    issues.push(
      issue(
        "schedule_conflicts_with_calendar",
        ["scheduledAt"],
        "Scheduled time must match the deliverable calendar schedule",
      ),
    );
  }

  if (input.scheduledAt !== null) {
    if (
      socialScheduleOutsideCampaignWindow(input.scheduledAt, context.campaign)
    ) {
      issues.push(
        issue(
          "schedule_outside_campaign",
          ["scheduledAt"],
          "Scheduled time is outside the campaign window",
        ),
      );
    }
    if (
      socialScheduleBeforeDeliverableDue(input.scheduledAt, context.deliverable)
    ) {
      issues.push(
        issue(
          "schedule_before_due",
          ["scheduledAt"],
          "Distribution cannot be scheduled before the deliverable is due",
        ),
      );
    }
  }

  const knownEvidence = new Set(context.knownSourceEvidenceIds);
  for (const [index, evidenceId] of input.sourceEvidenceIds.entries()) {
    if (!knownEvidence.has(evidenceId)) {
      issues.push(
        issue(
          "source_evidence_not_found",
          ["sourceEvidenceIds", index],
          "Source evidence is not an application-scoped evidence record",
        ),
      );
    }
  }

  const sorted = sortIssues(issues);
  return SocialExportValidationSchema.parse({
    valid: sorted.length === 0,
    issues: sorted,
  });
}

export type SocialExportDigestSubject = Omit<
  SocialExportPackageRevision,
  "sha256" | "createdAt" | "createdBy"
>;

export function socialExportDigestInput(
  revision: SocialExportDigestSubject,
): Record<string, unknown> {
  return {
    digestVersion: SOCIAL_EXPORT_DIGEST_VERSION,
    applicationId: revision.applicationId,
    packageId: revision.packageId,
    revision: revision.revision,
    campaignId: revision.campaignId,
    campaignRevision: revision.campaignRevision,
    deliverableId: revision.deliverableId,
    deliverableRevision: revision.deliverableRevision,
    constraintPack: revision.constraintPack,
    accountRef: revision.accountRef,
    locale: revision.locale,
    copy: revision.copy,
    thread: revision.thread,
    media: revision.media,
    destination: revision.destination,
    scheduledAt: revision.scheduledAt,
    checklist: revision.checklist,
    sourceEvidenceIds: revision.sourceEvidenceIds,
  };
}

export function socialExportPackageSha256(
  revision: SocialExportDigestSubject,
): string {
  return canonicalSha256(socialExportDigestInput(revision));
}

/** Portable, provider-neutral JSON export derived from a stored revision. */
export function socialExportBundle(
  revision: SocialExportPackageRevision,
): SocialExportBundle {
  return SocialExportBundleSchema.parse({
    exportFormat: "lantern.social_export",
    exportVersion: "1.0.0",
    applicationId: revision.applicationId,
    packageId: revision.packageId,
    revision: revision.revision,
    packageSha256: revision.sha256,
    campaignId: revision.campaignId,
    campaignRevision: revision.campaignRevision,
    deliverableId: revision.deliverableId,
    deliverableRevision: revision.deliverableRevision,
    constraintPack: revision.constraintPack,
    accountRef: revision.accountRef,
    locale: revision.locale,
    copy: revision.copy,
    thread: revision.thread,
    media: revision.media,
    destination: revision.destination,
    scheduledAt: revision.scheduledAt,
    checklist: revision.checklist,
    sourceEvidenceIds: revision.sourceEvidenceIds,
    createdAt: revision.createdAt,
  });
}

/**
 * Fence longer than any backtick run in the content (min three) so quoted
 * operator copy can never terminate its own code block early.
 */
function markdownFence(content: string): string {
  let longestRun = 0;
  let run = 0;
  for (const char of content) {
    if (char === "`") {
      run += 1;
      if (run > longestRun) {
        longestRun = run;
      }
    } else {
      run = 0;
    }
  }
  const fenceLength = longestRun + 1 < 3 ? 3 : longestRun + 1;
  return "`".repeat(fenceLength);
}

function markdownCell(value: string): string {
  return value
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/([\\*_[\]()<>|])/g, "\\$1")
    .replace(/`/g, "\\`")
    .trim();
}

/**
 * Render stable Markdown from the canonical revision. Re-rendering the same
 * revision is byte-identical; operator copy is quoted verbatim.
 */
export function renderSocialExportMarkdown(
  revision: SocialExportPackageRevision,
): string {
  const lines: string[] = [];
  lines.push(
    `# Social export ${revision.packageId} revision ${String(revision.revision)}`,
  );
  lines.push("");
  lines.push(`- Digest (sha256): \`${revision.sha256}\``);
  lines.push(`- Application: \`${revision.applicationId}\``);
  lines.push(
    `- Campaign: \`${revision.campaignId}\` revision ${String(revision.campaignRevision)}`,
  );
  lines.push(
    `- Deliverable: \`${revision.deliverableId}\` revision ${String(revision.deliverableRevision)}`,
  );
  lines.push(
    `- Placement: ${revision.constraintPack.platform} / ${revision.constraintPack.placement} (constraint pack ${revision.constraintPack.key}@${String(revision.constraintPack.revision)})`,
  );
  lines.push(`- Account: ${revision.accountRef ?? "not provided"}`);
  lines.push(`- Locale: ${revision.locale}`);
  lines.push(`- Scheduled at: ${revision.scheduledAt ?? "not scheduled"}`);
  lines.push(`- Created: ${revision.createdAt} by ${revision.createdBy}`);
  lines.push("");

  lines.push("## Copy");
  lines.push("");
  const copyFence = markdownFence(revision.copy);
  lines.push(`${copyFence}text`);
  lines.push(revision.copy);
  lines.push(copyFence);
  lines.push("");

  lines.push("## Thread");
  lines.push("");
  if (revision.thread.length === 0) {
    lines.push("No continuation items.");
  } else {
    for (const [index, item] of revision.thread.entries()) {
      lines.push(`### ${String(index + 1)}. ${item.key}`);
      lines.push("");
      const itemFence = markdownFence(item.text);
      lines.push(`${itemFence}text`);
      lines.push(item.text);
      lines.push(itemFence);
      lines.push("");
    }
  }
  lines.push("");

  lines.push("## Media manifest");
  lines.push("");
  if (revision.media.length === 0) {
    lines.push("No media.");
  } else {
    lines.push(
      "| # | Key | Kind | Role | MIME | Checksum | Dimensions | Duration | Alt text |",
    );
    lines.push(
      "| - | --- | ---- | ---- | ---- | -------- | ---------- | -------- | -------- |",
    );
    for (const [index, item] of revision.media.entries()) {
      const dimensions =
        item.width !== null && item.height !== null
          ? `${String(item.width)}x${String(item.height)}`
          : "not recorded";
      lines.push(
        `| ${String(index + 1)} | ${item.key} | ${item.kind} | ${item.role} | ${item.mimeType} | \`${item.checksumSha256}\` | ${dimensions} | ${item.durationSeconds === null ? "not recorded" : `${String(item.durationSeconds)}s`} | ${item.altText === null ? "not provided" : markdownCell(item.altText)} |`,
      );
    }
  }
  lines.push("");

  lines.push("## Destination");
  lines.push("");
  if (revision.destination === null) {
    lines.push("No destination field.");
  } else {
    lines.push(
      `- Canonical URL: ${markdownCell(revision.destination.canonicalUrl)}`,
    );
    lines.push(`- Source URL: ${markdownCell(revision.destination.url)}`);
    lines.push(
      `- UTM source: ${markdownCell(revision.destination.utm.source)}`,
    );
    lines.push(
      `- UTM medium: ${markdownCell(revision.destination.utm.medium)}`,
    );
    lines.push(
      `- UTM campaign: ${markdownCell(revision.destination.utm.campaign)}`,
    );
    lines.push(
      `- UTM content: ${markdownCell(revision.destination.utm.content ?? "not set")}`,
    );
    lines.push(
      `- UTM term: ${markdownCell(revision.destination.utm.term ?? "not set")}`,
    );
  }
  lines.push("");

  lines.push("## Checklist");
  lines.push("");
  if (revision.checklist.length === 0) {
    lines.push("No checklist entries.");
  } else {
    for (const item of revision.checklist) {
      const label =
        item.state === "completed"
          ? "completed"
          : `waived: ${item.reason ?? "no reason recorded"}`;
      lines.push(
        `- [${item.state === "completed" ? "x" : " "}] ${item.key} — ${markdownCell(label)}`,
      );
    }
  }
  lines.push("");

  lines.push("## Source evidence");
  lines.push("");
  if (revision.sourceEvidenceIds.length === 0) {
    lines.push("No source evidence referenced.");
  } else {
    for (const evidenceId of revision.sourceEvidenceIds) {
      lines.push(`- \`${evidenceId}\``);
    }
  }
  lines.push("");

  return lines.join("\n");
}
