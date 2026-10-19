import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  IntegrationConnectionIdSchema,
  RepositoryBindingIdSchema,
} from "./identifiers.js";

export const githubProvider = "github";
export const repositoryCiEvidenceCollectionCapability =
  "evidence.collect.repository_ci.github";

/** Collection-cursor stream for one binding; shared by collector and reads. */
export const repositoryCiStreamPrefix = "repository_ci.github.";
export const repositoryCiStream = (bindingId: string): string =>
  `${repositoryCiStreamPrefix}${bindingId}`;
export const githubRepositoryReadScope = "repo:read";
// ponytail: like mastodonAdapterRevision, a manually bumped marker for the
// request/response mapping this adapter implements (no versioned SDK to pin).
export const githubAdapterRevision = "github@1.0.0";

const GitHubShaSchema = z.string().regex(/^[a-f0-9]{40}$/);

// Shared with the adapter's GitHubCheckRunSchema (packages/adapters/src/
// github.ts) so a value GitHub adds only needs updating in one place.
export const GitHubCheckStatusSchema = z.enum([
  "queued",
  "in_progress",
  "completed",
  "waiting",
  "requested",
  "pending",
]);
export const GitHubCheckConclusionSchema = z.enum([
  "success",
  "failure",
  "neutral",
  "cancelled",
  "timed_out",
  "action_required",
  "stale",
  "skipped",
  "startup_failure",
]);

// Single source of truth for the identity format, shared by the schema
// (test) and the parser (exec) below so the two can never drift apart.
const GITHUB_REPOSITORY_IDENTITY_PATTERN =
  /^github:\/\/installations\/([0-9]+)\/repositories\/([0-9]+)$/;
/** The same pattern for PostgreSQL `~` filters (ARE accepts this syntax). */
export const githubRepositoryIdentityPatternSource =
  GITHUB_REPOSITORY_IDENTITY_PATTERN.source;

/**
 * GitHub repository IDs (not owner/name, which change on rename or transfer)
 * are the immutable identity. The installation ID is embedded so a binding
 * is also pinned to the exact GitHub App installation that authorized it.
 */
export const GitHubRepositoryIdentitySchema = z
  .string()
  .regex(GITHUB_REPOSITORY_IDENTITY_PATTERN);

export function githubRepositoryIdentity(
  installationId: string,
  repositoryId: string,
): string {
  return `github://installations/${installationId}/repositories/${repositoryId}`;
}

export function parseGitHubRepositoryIdentity(identity: string): {
  installationId: string;
  repositoryId: string;
} {
  const match = GITHUB_REPOSITORY_IDENTITY_PATTERN.exec(identity);
  if (!match?.[1] || !match[2]) {
    throw new Error(`Invalid GitHub repository identity: ${identity}`);
  }
  return { installationId: match[1], repositoryId: match[2] };
}

// A GitHub login (org or user): alphanumeric or single hyphens, no
// leading/trailing/consecutive hyphen, max 39 chars — narrower than a
// repository name, which additionally allows `.`/`_` and up to 100 chars.
const GitHubOwnerSchema = z
  .string()
  .min(1)
  .max(39)
  .regex(/^[A-Za-z0-9](?:-?[A-Za-z0-9])*$/);

const GitHubRepositoryNameSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9._-]+$/);

// A subset of git check-ref-format: no whitespace, control characters, or
// ref metacharacters; no leading/trailing slash, empty segment, segment
// starting with a dot, ".lock" segment suffix, trailing dot, "..", or "@{".
export const GitHubBranchNameSchema = z
  .string()
  .min(1)
  .max(250)
  .regex(
    /^(?!\/)(?!.*\/$)(?!.*\/\/)(?!.*\.\.)(?!.*@\{)(?!\.)(?!.*\/\.)(?!.*\.$)(?!.*\.lock(?:\/|$))[^\s~^:?*[\\\p{Cc}]+$/u,
  );

// Workflow display names (the collector matches job.workflow_name) may
// contain spaces, so entries are trimmed rather than rejected for them.
const GitHubWorkflowNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(250)
  .regex(/^[^\p{Cc}]+$/u);

// Allowlists are sets: duplicates are rejected (not silently merged) and the
// accepted set is sorted so equal policies always hash and store identically.
function uniqueSortedList<T extends z.ZodType<string>>(
  item: T,
  bounds: { min: number; max: number },
) {
  return z
    .array(item)
    .min(bounds.min)
    .max(bounds.max)
    .superRefine((values, context) => {
      if (new Set(values).size !== values.length)
        context.addIssue({ code: "custom", message: "Entries must be unique" });
    })
    .transform((values) => [...values].sort());
}

const RepositoryBindingPolicyShape = {
  owner: GitHubOwnerSchema,
  name: GitHubRepositoryNameSchema,
  allowedBaseBranches: uniqueSortedList(GitHubBranchNameSchema, {
    min: 1,
    max: 50,
  }),
  allowedWorkflows: uniqueSortedList(GitHubWorkflowNameSchema, {
    min: 0,
    max: 100,
  }).default([]),
  issueProject: z.string().trim().min(1).max(200).nullable().default(null),
};

export const RepositoryBindingInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    repositoryIdentity: GitHubRepositoryIdentitySchema,
    ...RepositoryBindingPolicyShape,
  })
  .strict();
export type RepositoryBindingInput = z.infer<
  typeof RepositoryBindingInputSchema
>;

/**
 * connectionId and repositoryIdentity are fixed at creation; update carries
 * only the mutable descriptive/policy fields (strict, so an attempt to send
 * either immutable field is rejected rather than ignored).
 */
export const RepositoryBindingCreateRequestSchema =
  RepositoryBindingInputSchema.extend({
    requestId: z.uuid(),
  }).strict();
export type RepositoryBindingCreateRequest = z.input<
  typeof RepositoryBindingCreateRequestSchema
>;

export const RepositoryBindingUpdateRequestSchema = z
  .object({
    requestId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    ...RepositoryBindingPolicyShape,
    // Update replaces the whole policy: omitting a field must fail closed,
    // not silently default (an empty workflow list means "all workflows").
    allowedWorkflows: RepositoryBindingPolicyShape.allowedWorkflows.unwrap(),
    issueProject: RepositoryBindingPolicyShape.issueProject.unwrap(),
  })
  .strict();
export type RepositoryBindingUpdateRequest = z.input<
  typeof RepositoryBindingUpdateRequestSchema
>;

export const RepositoryBindingEnabledRequestSchema = z
  .object({
    requestId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    enabled: z.boolean(),
  })
  .strict();
export type RepositoryBindingEnabledRequest = z.input<
  typeof RepositoryBindingEnabledRequestSchema
>;

const CollectionBoundsShape = {
  pageSize: z.number().int().min(1).max(100).default(50),
  pageLimit: z.number().int().min(1).max(20).default(5),
  itemLimit: z.number().int().min(1).max(500).default(200),
  freshnessHours: z.number().int().min(1).max(168).default(24),
};

/** Operator request; binding identity is derived server-side, never sent. */
export const RepositoryCiCollectionQueueRequestSchema = z
  .object({ requestId: z.uuid(), ...CollectionBoundsShape })
  .strict();
export type RepositoryCiCollectionQueueRequest = z.input<
  typeof RepositoryCiCollectionQueueRequestSchema
>;

export const RepositoryCiEvidenceCollectionInputSchema = z
  .object({
    provider: z.literal(githubProvider),
    bindingId: RepositoryBindingIdSchema,
    expectedRepositoryIdentity: GitHubRepositoryIdentitySchema,
    ...CollectionBoundsShape,
  })
  .strict();
export type RepositoryCiEvidenceCollectionInput = z.infer<
  typeof RepositoryCiEvidenceCollectionInputSchema
>;

export const RepositoryCiItemTypeSchema = z.enum([
  "issue",
  "pull_request",
  "review",
  "check_run",
]);
export type RepositoryCiItemType = z.infer<typeof RepositoryCiItemTypeSchema>;

// Bounded, control-character-stripped free text from GitHub issues, PR
// descriptions, commit messages, and review bodies. This is untrusted
// provider content: it is stored verbatim as inert data (never parsed,
// rendered, or treated as instructions) and only ever bounded/sanitized for
// storage hygiene — see packages/core/src/repository-ci-evidence.ts.
const UntrustedRepositoryTextSchema = z.string().max(4_000).nullable();

export const RepositoryIssueEvidenceContentSchema = z
  .object({
    kind: z.literal("repository_issue"),
    schemaVersion: z.literal("1.0.0"),
    provider: z.literal(githubProvider),
    repositoryId: z.string().min(1).max(50),
    number: z.number().int().positive(),
    nodeId: z.string().min(1).max(200),
    state: z.enum(["open", "closed"]),
    title: UntrustedRepositoryTextSchema,
    bodyText: UntrustedRepositoryTextSchema,
    sourceUrl: z.string().min(1).max(2_048),
    untrusted: z.literal(true),
  })
  .strict();
export type RepositoryIssueEvidenceContent = z.infer<
  typeof RepositoryIssueEvidenceContentSchema
>;

export const RepositoryPullRequestEvidenceContentSchema = z
  .object({
    kind: z.literal("repository_pull_request"),
    schemaVersion: z.literal("1.0.0"),
    provider: z.literal(githubProvider),
    repositoryId: z.string().min(1).max(50),
    number: z.number().int().positive(),
    nodeId: z.string().min(1).max(200),
    state: z.enum(["open", "closed", "merged"]),
    draft: z.boolean(),
    baseBranch: GitHubBranchNameSchema,
    headBranch: GitHubBranchNameSchema,
    headSha: GitHubShaSchema,
    mergedAt: IsoDateTimeSchema.nullable(),
    title: UntrustedRepositoryTextSchema,
    bodyText: UntrustedRepositoryTextSchema,
    sourceUrl: z.string().min(1).max(2_048),
    untrusted: z.literal(true),
  })
  .strict();
export type RepositoryPullRequestEvidenceContent = z.infer<
  typeof RepositoryPullRequestEvidenceContentSchema
>;

export const RepositoryReviewEvidenceContentSchema = z
  .object({
    kind: z.literal("repository_review"),
    schemaVersion: z.literal("1.0.0"),
    provider: z.literal(githubProvider),
    repositoryId: z.string().min(1).max(50),
    pullRequestNumber: z.number().int().positive(),
    reviewId: z.string().min(1).max(200),
    state: z.enum([
      "approved",
      "changes_requested",
      "commented",
      "dismissed",
      "pending",
    ]),
    authorLogin: z.string().min(1).max(400).nullable(),
    submittedAt: IsoDateTimeSchema.nullable(),
    bodyText: UntrustedRepositoryTextSchema,
    sourceUrl: z.string().min(1).max(2_048),
    untrusted: z.literal(true),
  })
  .strict();
export type RepositoryReviewEvidenceContent = z.infer<
  typeof RepositoryReviewEvidenceContentSchema
>;

export const RepositoryCommitEvidenceContentSchema = z
  .object({
    kind: z.literal("repository_commit"),
    schemaVersion: z.literal("1.0.0"),
    provider: z.literal(githubProvider),
    repositoryId: z.string().min(1).max(50),
    sha: GitHubShaSchema,
    parentShas: z.array(GitHubShaSchema).max(50),
    authorLogin: z.string().min(1).max(400).nullable(),
    authoredAt: IsoDateTimeSchema.nullable(),
    message: UntrustedRepositoryTextSchema,
    sourceUrl: z.string().min(1).max(2_048),
    untrusted: z.literal(true),
  })
  .strict();
export type RepositoryCommitEvidenceContent = z.infer<
  typeof RepositoryCommitEvidenceContentSchema
>;

// A check-run's identity for "current state" purposes is (repository, head
// SHA, workflow, check name) — NOT the provider's check_run id, which a
// rerun always mints fresh. Keying the current-state projection this way
// means a rerun naturally becomes an update of the same row (see
// recordRepositoryCiItemInTransaction), while every individual run/rerun
// still lands in evidence_records forever, immutable and unerased.
export const RepositoryCheckEvidenceContentSchema = z
  .object({
    kind: z.literal("repository_check"),
    schemaVersion: z.literal("1.0.0"),
    provider: z.literal(githubProvider),
    repositoryId: z.string().min(1).max(50),
    headSha: GitHubShaSchema,
    workflowName: z.string().min(1).max(250),
    checkName: z.string().min(1).max(250),
    checkRunId: z.string().min(1).max(200),
    attempt: z.number().int().min(1),
    status: GitHubCheckStatusSchema,
    conclusion: GitHubCheckConclusionSchema.nullable(),
    startedAt: IsoDateTimeSchema.nullable(),
    completedAt: IsoDateTimeSchema.nullable(),
    detailsUrl: z.string().min(1).max(2_048).nullable(),
    untrusted: z.literal(true),
  })
  .strict();
export type RepositoryCheckEvidenceContent = z.infer<
  typeof RepositoryCheckEvidenceContentSchema
>;

export const RepositoryCiEvidenceContentSchema = z.discriminatedUnion("kind", [
  RepositoryIssueEvidenceContentSchema,
  RepositoryPullRequestEvidenceContentSchema,
  RepositoryReviewEvidenceContentSchema,
  RepositoryCommitEvidenceContentSchema,
  RepositoryCheckEvidenceContentSchema,
]);
export type RepositoryCiEvidenceContent = z.infer<
  typeof RepositoryCiEvidenceContentSchema
>;

export const REPOSITORY_CI_EVIDENCE_SOURCE = "repository_ci:github";
