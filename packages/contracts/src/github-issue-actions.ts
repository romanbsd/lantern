import { z } from "zod";
import {
  ApplicationIdSchema,
  RepositoryBindingIdSchema,
  RoadmapItemIdSchema,
} from "./identifiers.js";

/** Lantern authorization labels; neither implies a GitHub provider grant. */
export const githubIssueCreateCapability = "repository.issue.create.github";
export const githubIssueWriteScope = "issues:write";
export const githubIssueContentTitleLimit = 200;
export const githubIssueContentBodyLimit = 20_000;
export const githubIssueMarkerPrefix = "<!-- lantern:github-issue:v1:";
export const githubIssueMarkerSuffix = " -->";
export const githubIssueContentBodySeparator = "\n\n";
export const githubIssueScopeUuidLength = 36;
export const githubIssueMarkerLength =
  githubIssueMarkerPrefix.length +
  3 * githubIssueScopeUuidLength +
  2 + // The two colons between the three scoped UUIDs.
  githubIssueMarkerSuffix.length;
export const githubIssueContentBodyMaxLength =
  githubIssueContentBodyLimit +
  githubIssueContentBodySeparator.length +
  githubIssueMarkerLength;

const defaultIgnorableCodePoint = /\p{Default_Ignorable_Code_Point}/gu;
const markerLikeComment = /<!--[\p{White_Space}]*lantern[\p{White_Space}]*:/iu;
const meaningfulText = /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u;
const titleControlOrBidi = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

export const GitHubIssueContentInputSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    bindingId: RepositoryBindingIdSchema,
    roadmapItemId: RoadmapItemIdSchema,
    title: z.string().min(1).max(githubIssueContentTitleLimit),
    body: z.string().min(1).max(githubIssueContentBodyLimit),
  })
  .strict()
  .superRefine((value, context) => {
    if (!hasMeaningfulText(value.title)) {
      context.addIssue({
        code: "custom",
        path: ["title"],
        message: "Title must contain non-whitespace, non-format text",
      });
    }
    if (titleControlOrBidi.test(value.title)) {
      context.addIssue({
        code: "custom",
        path: ["title"],
        message:
          "Title must not contain control or bidirectional formatting characters",
      });
    }
    if (!hasMeaningfulText(value.body)) {
      context.addIssue({
        code: "custom",
        path: ["body"],
        message: "Body must contain non-whitespace, non-format text",
      });
    }
    if (hasBodyControlCharacters(value.body)) {
      context.addIssue({
        code: "custom",
        path: ["body"],
        message: "Body contains a forbidden control character",
      });
    }
    if (containsMarkerLikeComment(value.body)) {
      context.addIssue({
        code: "custom",
        path: ["body"],
        message: "Body must not contain a Lantern marker-like comment",
      });
    }
  });
export type GitHubIssueContentInput = z.infer<
  typeof GitHubIssueContentInputSchema
>;

export const GitHubIssueContentIntentSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    applicationId: ApplicationIdSchema,
    bindingId: RepositoryBindingIdSchema,
    roadmapItemId: RoadmapItemIdSchema,
    title: z.string().min(1).max(githubIssueContentTitleLimit),
    body: z.string().min(1).max(githubIssueContentBodyMaxLength),
    marker: z.string().length(githubIssueMarkerLength),
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type GitHubIssueContentIntent = z.infer<
  typeof GitHubIssueContentIntentSchema
>;

function hasMeaningfulText(value: string): boolean {
  return meaningfulText.test(value);
}

function containsMarkerLikeComment(value: string): boolean {
  // Detection only: preserve the original input for approval and dispatch.
  const detectionCopy = value.replace(defaultIgnorableCodePoint, "");
  return markerLikeComment.test(detectionCopy);
}

// Keep CR/LF and TAB exactly as supplied in issue Markdown.
function hasBodyControlCharacters(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}
