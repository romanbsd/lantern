import { z } from "zod";
import { JsonDiffEntrySchema } from "./common.js";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  RepositoryBindingIdSchema,
  RoadmapDecisionIdSchema,
  RoadmapItemIdSchema,
} from "./identifiers.js";
import {
  GitHubIssueContentInputSchema,
  GitHubIssueContentIntentSchema,
} from "./github-issue-actions.js";
import {
  GitHubRepositoryIdentitySchema,
  GitHubBranchNameSchema,
  githubProvider,
  parseGitHubRepositoryIdentity,
  RepositoryBindingInputSchema,
} from "./repository-ci-evidence.js";

export const githubIssueCreateAdapterRevision = "github-issue-create.v1";
export const githubIssueCreateAutonomyProfile =
  "github_issue_create_one_shot_v1";
export const githubIssueCreateActionKind = "github_issue_create";
export const githubIssueWriteConnectionProvider = "github_issue_write";
export const githubIssueWriteConnectionManifestRevision =
  "github-issue-write.v1";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const MAX_SAFE_ID_DIGITS = String(Number.MAX_SAFE_INTEGER).length;
export const GitHubCanonicalPositiveIdSchema = z
  .string()
  .max(MAX_SAFE_ID_DIGITS)
  .regex(/^[1-9][0-9]*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));

function isCanonicalPositiveSafeId(value: string): boolean {
  return GitHubCanonicalPositiveIdSchema.safeParse(value).success;
}

/** The provider identity with the request path's canonical numeric ID rules. */
export const CanonicalGitHubRepositoryIdentitySchema =
  GitHubRepositoryIdentitySchema.superRefine((identity, context) => {
    let installationId: string;
    let repositoryId: string;
    try {
      ({ installationId, repositoryId } =
        parseGitHubRepositoryIdentity(identity));
    } catch {
      context.addIssue({
        code: "custom",
        message: "GitHub repository identity is malformed",
      });
      return;
    }
    if (
      !isCanonicalPositiveSafeId(installationId) ||
      !isCanonicalPositiveSafeId(repositoryId)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "GitHub repository identity must use canonical safe numeric IDs",
      });
    }
  });

/** A normalized receipt fact for a provider-confirmed issue create/read. */
export const GitHubIssueConfirmedEffectSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    applicationId: ApplicationIdSchema.refine(
      (value) => value === value.toLowerCase(),
    ),
    bindingId: RepositoryBindingIdSchema.refine(
      (value) => value === value.toLowerCase(),
    ),
    roadmapItemId: RoadmapItemIdSchema.refine(
      (value) => value === value.toLowerCase(),
    ),
    repositoryIdentity: CanonicalGitHubRepositoryIdentitySchema,
    requestSha256: Sha256Schema,
    contentSha256: Sha256Schema,
    issueId: GitHubCanonicalPositiveIdSchema,
    issueNumber: z.number().int().positive(),
  })
  .strict();
export type GitHubIssueConfirmedEffect = z.infer<
  typeof GitHubIssueConfirmedEffectSchema
>;

const SnapshotVersionSchema = z.number().int().positive();
const NonblankText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0)
    .refine((value) => !/[\p{Cc}]/u.test(value));

// Reuse the content helper's exact title/body bounds. Its semantic checks are
// run by the canonical issue-content parser in core once all scoped IDs exist.
const IssueTextShape = GitHubIssueContentInputSchema.shape;
const proposalValidationApplicationId = "00000000-0000-4000-8000-000000000000";

function validateProposalIssueText(
  value: Pick<
    GitHubIssueCreateProposalInput,
    "bindingId" | "roadmapItemId" | "title" | "body"
  >,
  context: z.RefinementCtx,
) {
  const result = GitHubIssueContentInputSchema.safeParse({
    applicationId: proposalValidationApplicationId,
    bindingId: value.bindingId,
    roadmapItemId: value.roadmapItemId,
    title: value.title,
    body: value.body,
  });
  if (!result.success) {
    for (const issue of result.error.issues) {
      if (issue.path[0] === "title" || issue.path[0] === "body")
        context.addIssue({
          code: "custom",
          path: issue.path,
          message: issue.message,
        });
    }
  }
}

export const GitHubIssueCreateProposalInputSchema = z
  .object({
    requestId: IdempotencyKeySchema,
    bindingId: RepositoryBindingIdSchema,
    roadmapItemId: RoadmapItemIdSchema,
    writeConnectionId: IntegrationConnectionIdSchema,
    baseBranch: GitHubBranchNameSchema,
    title: IssueTextShape.title,
    body: IssueTextShape.body,
  })
  .strict()
  .superRefine(validateProposalIssueText);
export type GitHubIssueCreateProposalInput = z.input<
  typeof GitHubIssueCreateProposalInputSchema
>;

const RepositorySnapshotSchema = z
  .object({
    bindingId: RepositoryBindingIdSchema,
    version: SnapshotVersionSchema,
    readConnectionId: IntegrationConnectionIdSchema,
    repositoryIdentity: GitHubRepositoryIdentitySchema,
    owner: RepositoryBindingInputSchema.shape.owner,
    name: RepositoryBindingInputSchema.shape.name,
    baseBranch: GitHubBranchNameSchema,
  })
  .strict();

const DecisionSnapshotSchema = z
  .object({
    id: RoadmapDecisionIdSchema,
    requestSha256: Sha256Schema,
    citedEvidenceId: EvidenceIdSchema,
    policyVersion: NonblankText(50),
  })
  .strict();

const WriteConnectionSnapshotSchema = z
  .object({
    id: IntegrationConnectionIdSchema,
    version: SnapshotVersionSchema,
    manifestRevision: z.literal(githubIssueWriteConnectionManifestRevision),
    accountIdentity: GitHubRepositoryIdentitySchema,
  })
  .strict();

const GitHubIssueCreateActionRequestInputShape = {
  schemaVersion: z.literal("1.0.0"),
  kind: z.literal(githubIssueCreateActionKind),
  provider: z.literal(githubProvider),
  adapterRevision: z.literal(githubIssueCreateAdapterRevision),
  applicationId: ApplicationIdSchema,
  content: GitHubIssueContentIntentSchema,
  repository: RepositorySnapshotSchema,
  decision: DecisionSnapshotSchema,
  writeConnection: WriteConnectionSnapshotSchema,
};

const GitHubIssueCreateActionRequestShape = {
  ...GitHubIssueCreateActionRequestInputShape,
  previewDiff: JsonDiffEntrySchema.array().min(1).max(12),
};

function addIssue(
  context: z.RefinementCtx,
  path: (string | number)[],
  message: string,
) {
  context.addIssue({ code: "custom", path, message });
}

function validateRequestRelationships(
  value: {
    applicationId: string;
    content: z.infer<typeof GitHubIssueContentIntentSchema>;
    repository: z.infer<typeof RepositorySnapshotSchema>;
    decision: z.infer<typeof DecisionSnapshotSchema>;
    writeConnection: z.infer<typeof WriteConnectionSnapshotSchema>;
  },
  context: z.RefinementCtx,
) {
  if (value.applicationId !== value.content.applicationId)
    addIssue(
      context,
      ["applicationId"],
      "Application scope does not match content",
    );
  if (value.repository.bindingId !== value.content.bindingId)
    addIssue(
      context,
      ["repository", "bindingId"],
      "Binding scope does not match content",
    );
  if (value.repository.readConnectionId === value.writeConnection.id)
    addIssue(
      context,
      ["writeConnection", "id"],
      "Read and write connections must be distinct",
    );
  if (
    value.repository.repositoryIdentity !==
    value.writeConnection.accountIdentity
  )
    addIssue(
      context,
      ["writeConnection", "accountIdentity"],
      "Write account repository identity does not match the binding",
    );

  const persistedIds = [
    ["applicationId", value.applicationId],
    ["content", "applicationId", value.content.applicationId],
    ["content", "bindingId", value.content.bindingId],
    ["content", "roadmapItemId", value.content.roadmapItemId],
    ["repository", "bindingId", value.repository.bindingId],
    ["repository", "readConnectionId", value.repository.readConnectionId],
    ["decision", "id", value.decision.id],
    ["decision", "citedEvidenceId", value.decision.citedEvidenceId],
    ["writeConnection", "id", value.writeConnection.id],
  ] as const;
  for (const entry of persistedIds) {
    const path = entry.slice(0, -1) as (string | number)[];
    const id = entry[entry.length - 1];
    if (typeof id === "string" && id !== id.toLowerCase())
      addIssue(context, path, "Persisted UUID identifiers must be lowercase");
  }
}

export const GitHubIssueCreateActionRequestSchema = z
  .object(GitHubIssueCreateActionRequestShape)
  .strict()
  .superRefine(validateRequestRelationships);
export type GitHubIssueCreateActionRequest = z.infer<
  typeof GitHubIssueCreateActionRequestSchema
>;

export const GitHubIssueCreateActionRequestInputSchema = z
  .object(GitHubIssueCreateActionRequestInputShape)
  .strict()
  .superRefine(validateRequestRelationships);
export type GitHubIssueCreateActionRequestInput = z.input<
  typeof GitHubIssueCreateActionRequestInputSchema
>;
