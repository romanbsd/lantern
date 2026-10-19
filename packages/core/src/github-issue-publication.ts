import {
  GitHubIssueCreateActionRequestInputSchema,
  GitHubIssueCreateActionRequestSchema,
  parseGitHubRepositoryIdentity,
  type GitHubIssueCreateActionRequest,
  type GitHubIssueCreateActionRequestInput,
} from "@lantern/contracts";
import { canonicalJson, canonicalSha256 } from "./canonical-json.js";
import { parseGitHubIssueContentIntent } from "./github-issue-actions.js";

const MAX_SAFE_PROVIDER_ID = BigInt(Number.MAX_SAFE_INTEGER);

function validateSafeRepositoryIdentity(identity: string): void {
  const { installationId, repositoryId } =
    parseGitHubRepositoryIdentity(identity);
  for (const id of [installationId, repositoryId]) {
    if (id.length > 16)
      throw new Error(
        "GitHub repository identity contains an unsafe numeric ID",
      );
    const numeric = BigInt(id);
    if (
      numeric <= 0n ||
      numeric > MAX_SAFE_PROVIDER_ID ||
      String(numeric) !== id
    )
      throw new Error(
        "GitHub repository identity contains an unsafe numeric ID",
      );
  }
}

function canonicalPreview(
  request: Omit<GitHubIssueCreateActionRequest, "previewDiff">,
): GitHubIssueCreateActionRequest["previewDiff"] {
  return [
    { type: "CREATE", path: ["title"], value: request.content.title },
    { type: "CREATE", path: ["body"], value: request.content.body },
    {
      type: "CREATE",
      path: ["repository"],
      value: `${request.repository.owner}/${request.repository.name}`,
    },
    {
      type: "CREATE",
      path: ["baseBranch"],
      value: request.repository.baseBranch,
    },
    {
      type: "CREATE",
      path: ["roadmapItemId"],
      value: request.content.roadmapItemId,
    },
    { type: "CREATE", path: ["decisionId"], value: request.decision.id },
    {
      type: "CREATE",
      path: ["citedEvidenceId"],
      value: request.decision.citedEvidenceId,
    },
    {
      type: "CREATE",
      path: ["writeConnectionId"],
      value: request.writeConnection.id,
    },
  ];
}

/** Build a pure, fully scoped issue request and its exact deterministic preview. */
export function buildGitHubIssueCreateActionRequest(
  raw: GitHubIssueCreateActionRequestInput,
): GitHubIssueCreateActionRequest {
  const input = GitHubIssueCreateActionRequestInputSchema.parse(raw);
  const content = parseGitHubIssueContentIntent(input.content);
  validateSafeRepositoryIdentity(input.repository.repositoryIdentity);
  validateSafeRepositoryIdentity(input.writeConnection.accountIdentity);
  const request = { ...input, content };
  return GitHubIssueCreateActionRequestSchema.parse({
    ...request,
    previewDiff: canonicalPreview(request),
  });
}

/** Validate the complete approval artifact, including its canonical preview. */
export function parseGitHubIssueCreateActionRequest(
  raw: unknown,
): GitHubIssueCreateActionRequest {
  const request = GitHubIssueCreateActionRequestSchema.parse(raw);
  const content = parseGitHubIssueContentIntent(request.content);
  validateSafeRepositoryIdentity(request.repository.repositoryIdentity);
  validateSafeRepositoryIdentity(request.writeConnection.accountIdentity);
  const expectedPreview = canonicalPreview({ ...request, content });
  if (canonicalJson(request.previewDiff) !== canonicalJson(expectedPreview))
    throw new Error("GitHub issue create preview does not match the request");
  return request;
}

/** Hash the entire validated approval artifact, including scope snapshots. */
export function gitHubIssueCreateRequestSha256(raw: unknown): string {
  return canonicalSha256(parseGitHubIssueCreateActionRequest(raw));
}
