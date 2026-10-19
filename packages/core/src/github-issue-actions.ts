import {
  ApplicationIdSchema,
  githubIssueContentBodySeparator,
  GitHubIssueContentInputSchema,
  GitHubIssueContentIntentSchema,
  githubIssueMarkerPrefix,
  githubIssueMarkerSuffix,
  RepositoryBindingIdSchema,
  RoadmapItemIdSchema,
  type GitHubIssueContentIntent,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

/**
 * Build exact provider content from validated operator text and Lantern scope.
 * This helper has no authority or provider behavior; callers must revalidate
 * repository and roadmap state before proposing or dispatching an action.
 */
export function buildGitHubIssueContent(
  raw: unknown,
): GitHubIssueContentIntent {
  const input = GitHubIssueContentInputSchema.parse(raw);
  const applicationId = ApplicationIdSchema.parse(
    input.applicationId.toLowerCase(),
  );
  const bindingId = RepositoryBindingIdSchema.parse(
    input.bindingId.toLowerCase(),
  );
  const roadmapItemId = RoadmapItemIdSchema.parse(
    input.roadmapItemId.toLowerCase(),
  );
  const marker = markerFor(applicationId, bindingId, roadmapItemId);
  const body = `${input.body}${githubIssueContentBodySeparator}${marker}`;

  return GitHubIssueContentIntentSchema.parse({
    schemaVersion: "1.0.0",
    applicationId,
    bindingId,
    roadmapItemId,
    title: input.title,
    body,
    marker,
    contentSha256: canonicalSha256({ title: input.title, body }),
  });
}

/** Validate both the intent shape and its scope-bound content semantics. */
export function parseGitHubIssueContentIntent(
  raw: unknown,
): GitHubIssueContentIntent {
  const intent = GitHubIssueContentIntentSchema.parse(raw);
  if (
    intent.applicationId !== intent.applicationId.toLowerCase() ||
    intent.bindingId !== intent.bindingId.toLowerCase() ||
    intent.roadmapItemId !== intent.roadmapItemId.toLowerCase()
  ) {
    throw new Error("GitHub issue intent scope IDs must be lowercase");
  }

  const expectedMarker = markerFor(
    intent.applicationId,
    intent.bindingId,
    intent.roadmapItemId,
  );
  if (intent.marker !== expectedMarker) {
    throw new Error("GitHub issue intent marker does not match its scope");
  }
  if (intent.body.split(expectedMarker).length - 1 !== 1) {
    throw new Error(
      "GitHub issue intent must contain exactly one scope marker",
    );
  }
  const suffix = `${githubIssueContentBodySeparator}${expectedMarker}`;
  if (!intent.body.endsWith(suffix)) {
    throw new Error("GitHub issue intent marker must be the final body suffix");
  }

  const userBody = intent.body.slice(0, -suffix.length);
  GitHubIssueContentInputSchema.parse({
    applicationId: intent.applicationId,
    bindingId: intent.bindingId,
    roadmapItemId: intent.roadmapItemId,
    title: intent.title,
    body: userBody,
  });
  if (
    intent.contentSha256 !==
    canonicalSha256({ title: intent.title, body: intent.body })
  ) {
    throw new Error("GitHub issue intent content digest mismatch");
  }
  return intent;
}

function markerFor(
  applicationId: string,
  bindingId: string,
  roadmapItemId: string,
): string {
  return `${githubIssueMarkerPrefix}${applicationId}:${bindingId}:${roadmapItemId}${githubIssueMarkerSuffix}`;
}
