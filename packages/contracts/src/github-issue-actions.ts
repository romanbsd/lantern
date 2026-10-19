import { z } from "zod";
import {
  ApplicationIdSchema,
  RepositoryBindingIdSchema,
  RoadmapItemIdSchema,
} from "./identifiers.js";

/** Lantern authorization labels; neither implies a GitHub provider grant. */
export const githubIssueCreateCapability = "repository.issue.create.github";
export const githubIssueWriteScope = "issues:write";

export const GitHubIssueContentInputSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    bindingId: RepositoryBindingIdSchema,
    roadmapItemId: RoadmapItemIdSchema,
    title: z.string().min(1).max(200),
    body: z.string().min(1).max(20_000),
  })
  .strict()
  .superRefine((value, context) => {
    if (!hasNonWhitespace(value.title)) {
      context.addIssue({
        code: "custom",
        path: ["title"],
        message: "Title must not be blank",
      });
    }
    if (hasTitleControlCharacters(value.title)) {
      context.addIssue({
        code: "custom",
        path: ["title"],
        message: "Title must not contain control characters",
      });
    }
    if (!hasNonWhitespace(value.body)) {
      context.addIssue({
        code: "custom",
        path: ["body"],
        message: "Body must not be blank",
      });
    }
    if (hasBodyControlCharacters(value.body)) {
      context.addIssue({
        code: "custom",
        path: ["body"],
        message: "Body contains a forbidden control character",
      });
    }
    if (value.body.toLowerCase().includes("<!-- lantern:")) {
      context.addIssue({
        code: "custom",
        path: ["body"],
        message: "Body must not contain a Lantern marker",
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
    title: z.string().min(1).max(200),
    body: z.string().min(1).max(20_400),
    marker: z.string().min(1).max(300),
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type GitHubIssueContentIntent = z.infer<
  typeof GitHubIssueContentIntentSchema
>;

function hasNonWhitespace(value: string): boolean {
  return value.trim().length > 0;
}

function hasTitleControlCharacters(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(value);
}

// Keep CR/LF and TAB exactly as supplied in issue Markdown.
function hasBodyControlCharacters(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}
