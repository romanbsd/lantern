import { z } from "zod";
import { socialListeningEvidenceSourcePrefix } from "./social-listening.js";

export const publicForumProvider = "public-forum";
export const publicForumReadScope = "public_forum.read";
export const publicDiscussionEvidenceKind = "public_discussion";
export const publicDiscussionEvidenceSource = `${socialListeningEvidenceSourcePrefix}public_forum`;

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const PermiesUrlSchema = z
  .url({ protocol: /^https$/, hostname: z.regexes.domain })
  .max(2_048)
  .refine((value) => {
    const url = new URL(value);
    return (
      url.hostname.toLowerCase() === "permies.com" &&
      (url.pathname === "/f/39/fungi" ||
        /^\/t\/\d+(?:\/[^/]+)?$/.test(url.pathname)) &&
      !url.pathname.includes("\\") &&
      !/%(?:2f|5c|2e|25)/i.test(url.pathname) &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    );
  });

export const PublicDiscussionCoverageSchema = z.enum([
  "discovered_snippet",
  "original_thread",
  "partial",
]);
export type PublicDiscussionCoverage = z.infer<
  typeof PublicDiscussionCoverageSchema
>;

export const PublicDiscussionLifecycleSchema = z.enum(["active", "deleted"]);
export type PublicDiscussionLifecycle = z.infer<
  typeof PublicDiscussionLifecycleSchema
>;

/** Public forum material is a source claim and remains untrusted input. */
export const PublicDiscussionEvidenceContentSchema = z
  .object({
    kind: z.literal(publicDiscussionEvidenceKind),
    schemaVersion: z.literal("1.0.0"),
    provider: z.literal(publicForumProvider),
    sourceId: z.string().trim().min(1).max(120),
    externalKeySha256: Sha256Schema,
    sourceUrl: PermiesUrlSchema,
    query: z.string().trim().min(1).max(300),
    title: z.string().max(300).nullable(),
    excerpt: z.string().max(12_000).nullable(),
    sourceRevision: z.string().trim().min(1).max(200),
    sourceAuthoritySha256: Sha256Schema,
    sourceContentSha256: Sha256Schema,
    normalizedContentSha256: Sha256Schema,
    capturedAt: z.iso.datetime(),
    sourceTime: z.iso.datetime().nullable(),
    coverage: PublicDiscussionCoverageSchema,
    lifecycle: PublicDiscussionLifecycleSchema,
    untrusted: z.literal(true),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.lifecycle === "deleted" &&
      (value.title !== null || value.excerpt !== null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["excerpt"],
        message: "Deleted discussion evidence must not retain source text",
      });
    }
    if (
      value.lifecycle === "active" &&
      (!value.title?.trim() || !value.excerpt?.trim())
    ) {
      context.addIssue({
        code: "custom",
        path: ["excerpt"],
        message: "Active discussion evidence needs a bounded excerpt",
      });
    }
    if (
      value.sourceUrl.includes("/forums/rss/") ||
      value.sourceUrl.includes("/forums/search/")
    ) {
      context.addIssue({
        code: "custom",
        path: ["sourceUrl"],
        message: "Robots-disallowed Permies source paths cannot be evidence",
      });
    }
  });
export type PublicDiscussionEvidenceContent = z.infer<
  typeof PublicDiscussionEvidenceContentSchema
>;
