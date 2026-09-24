import {
  GitHubClient,
  GitHubError,
  type GitHubCheckRun,
  type GitHubCommit,
  type GitHubIssue,
  type GitHubPullRequest,
  type GitHubReview,
} from "@lantern/adapters";
import {
  parseCompanyDefinition,
  type CollectionCursor,
  type Evidence,
  type IntegrationConnection,
  type Provenance,
  type Run,
} from "@lantern/company-model";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  githubAdapterRevision,
  githubProvider,
  githubRepositoryReadScope,
  parseGitHubRepositoryIdentity,
  RepositoryCheckEvidenceContentSchema,
  RepositoryCiEvidenceCollectionInputSchema,
  RepositoryCommitEvidenceContentSchema,
  RepositoryIssueEvidenceContentSchema,
  RepositoryPullRequestEvidenceContentSchema,
  RepositoryReviewEvidenceContentSchema,
  repositoryCiEvidenceCollectionCapability,
  repositoryCiStream,
  REPOSITORY_CI_EVIDENCE_SOURCE,
  type RepositoryCiItemType,
} from "@lantern/contracts";
import { boundUntrustedRepositoryText } from "@lantern/core";
import {
  canonicalSha256,
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  PostgresRepositoryCiEvidenceStore,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type RepositoryBinding,
  type RepositoryCiEvidenceStore as RepositoryCiEvidenceStoreContract,
  type RepositoryCiItemState,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

type GitHubClientLike = Pick<
  GitHubClient,
  | "getRepository"
  | "listIssues"
  | "listPullRequests"
  | "listReviews"
  | "getCommit"
  | "listCheckRunsForRef"
  | "getWorkflowJob"
>;

type RepositoryCiEvidenceStore = Pick<
  RepositoryCiEvidenceStoreContract,
  | "getBinding"
  | "getCursor"
  | "recordItem"
  | "recordCollectionSuccess"
  | "recordCollectionFailure"
>;

type EvidenceRecorder = Pick<PostgresEvidenceStore, "record">;

type CollectionInput = ReturnType<
  typeof RepositoryCiEvidenceCollectionInputSchema.parse
>;

/**
 * Read-only foundation: every run walks issues and pull requests from page 1
 * up to `pageLimit`, bounded by `itemLimit`. GitHub's issues list supports an
 * incremental `since` watermark but pull requests do not, so this slice does
 * not carry a resumable position across runs — replay safety instead comes
 * entirely from the store's additive-correction upsert (stale/unchanged
 * observations are cheap no-ops).
 * ponytail: full walk every run; add a per-stream resumable cursor if
 * repository volume makes the walk too slow.
 */
export function createRepositoryCiEvidenceCollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  store: RepositoryCiEvidenceStore;
  evidence: EvidenceRecorder;
  environment: NodeJS.ProcessEnv;
  createClient(accessToken: string): GitHubClientLike;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = RepositoryCiEvidenceCollectionInputSchema.parse(run.input);
    const binding = await dependencies.store.getBinding(
      run.applicationId,
      input.bindingId,
    );
    if (!binding || !binding.enabled || binding.provider !== githubProvider)
      throw new NonRetryableAgentError(
        "Repository binding was not found for this application",
      );
    const connection = await dependencies.connections.get(
      run.applicationId,
      binding.connectionId,
    );
    assertUsableConnection(connection, run.applicationId, input);
    const identity = parseGitHubRepositoryIdentity(connection.accountIdentity);
    if (identity.repositoryId !== binding.repositoryId)
      throw new NonRetryableAgentError(
        "Repository binding does not match its connection's repository identity",
      );
    let secret: string;
    try {
      secret = resolveSecret(dependencies.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      if (error instanceof SecretResolutionError)
        throw new NonRetryableAgentError(
          "GitHub installation token cannot be resolved",
          { cause: error },
        );
      throw error;
    }
    const client = dependencies.createClient(secret);
    const stream = repositoryCiStream(binding.id);
    const previous = await dependencies.store.getCursor(
      run.applicationId,
      githubProvider,
      stream,
    );
    const attemptedAt = now();
    let itemCount = 0;
    let changedCount = 0;
    let issuePageCount = 0;
    let pullRequestPageCount = 0;
    let truncated = false;
    const budget = () => {
      itemCount += 1;
      if (itemCount > input.itemLimit)
        throw new NonRetryableAgentError(
          "Repository CI evidence item limit exceeded",
        );
    };

    try {
      // Repository names alone are not authority: a rename or ownership
      // transfer can point the same owner/name at a different repository
      // (or the same repository at a different owner/name). Revalidate the
      // immutable numeric id against the live API on every run.
      const repository = await client.getRepository(
        binding.owner,
        binding.name,
      );
      if (String(repository.id) !== binding.repositoryId)
        throw new NonRetryableAgentError(
          "Live repository id no longer matches the repository binding",
        );

      let issuePageUrl: string | null = null;
      for (; issuePageCount < input.pageLimit; issuePageCount += 1) {
        const page = await client.listIssues(binding.owner, binding.name, {
          page: issuePageCount + 1,
          pageSize: input.pageSize,
          ...(issuePageUrl ? { pageUrl: issuePageUrl } : {}),
        });
        const responseSha256 = canonicalSha256(page.issues);
        for (const issue of page.issues) {
          if (issue.pull_request) continue;
          budget();
          const stored = await recordIssue(
            dependencies.store,
            run,
            binding,
            issue,
            responseSha256,
            attemptedAt,
          );
          if (stored === "created" || stored === "updated") changedCount += 1;
        }
        issuePageUrl = page.nextPageUrl;
        if (!issuePageUrl) {
          issuePageCount += 1;
          break;
        }
      }
      if (issuePageUrl) truncated = true;

      let pullRequestPageUrl: string | null = null;
      for (
        ;
        pullRequestPageCount < input.pageLimit;
        pullRequestPageCount += 1
      ) {
        const page = await client.listPullRequests(
          binding.owner,
          binding.name,
          {
            page: pullRequestPageCount + 1,
            pageSize: input.pageSize,
            ...(pullRequestPageUrl ? { pageUrl: pullRequestPageUrl } : {}),
          },
        );
        const responseSha256 = canonicalSha256(page.pullRequests);
        for (const pullRequest of page.pullRequests) {
          budget();
          if (!binding.allowedBaseBranches.includes(pullRequest.base.ref))
            continue;
          const stored = await recordPullRequest(
            dependencies.store,
            run,
            binding,
            pullRequest,
            responseSha256,
            attemptedAt,
          );
          if (stored === "created" || stored === "updated") changedCount += 1;

          const reviewPage = await client.listReviews(
            binding.owner,
            binding.name,
            pullRequest.number,
            { pageSize: input.pageSize },
          );
          const reviewResponseSha256 = canonicalSha256(reviewPage.reviews);
          for (const review of reviewPage.reviews) {
            budget();
            const reviewStored = await recordReview(
              dependencies.store,
              run,
              binding,
              pullRequest,
              review,
              reviewResponseSha256,
              attemptedAt,
            );
            if (reviewStored === "created" || reviewStored === "updated")
              changedCount += 1;
          }

          budget();
          await recordCommit(
            dependencies.evidence,
            run,
            binding,
            await client.getCommit(
              binding.owner,
              binding.name,
              pullRequest.head.sha,
            ),
            attemptedAt,
          );

          const checkRunPage = await client.listCheckRunsForRef(
            binding.owner,
            binding.name,
            pullRequest.head.sha,
          );
          if (checkRunPage.totalCount > checkRunPage.checkRuns.length)
            truncated = true;
          const checkResponseSha256 = canonicalSha256(checkRunPage.checkRuns);
          for (const checkRun of checkRunPage.checkRuns) {
            let workflowName: string | null = null;
            try {
              const job = await client.getWorkflowJob(
                binding.owner,
                binding.name,
                checkRun.id,
              );
              workflowName = job.workflow_name;
            } catch (error) {
              if (error instanceof GitHubError && error.kind === "not_found")
                continue;
              throw error;
            }
            if (!workflowName) continue;
            if (
              binding.allowedWorkflows.length > 0 &&
              !binding.allowedWorkflows.includes(workflowName)
            )
              continue;
            budget();
            const checkStored = await recordCheckRun(
              dependencies.store,
              run,
              binding,
              checkRun,
              workflowName,
              checkResponseSha256,
              attemptedAt,
            );
            if (checkStored === "created" || checkStored === "updated")
              changedCount += 1;
          }
        }
        pullRequestPageUrl = page.nextPageUrl;
        if (!pullRequestPageUrl) {
          pullRequestPageCount += 1;
          break;
        }
      }
      if (pullRequestPageUrl) truncated = true;

      const checkpoint = await dependencies.store.recordCollectionSuccess(
        successCursor(previous, run, stream, attemptedAt, input.freshnessHours),
      );
      await progress({
        stage: "repository_ci_evidence_recorded",
        stream,
        issuePageCount,
        pullRequestPageCount,
        itemCount,
        changedCount,
        cursorVersion: checkpoint.version,
        truncated,
      });
      return {
        stream,
        issuePageCount,
        pullRequestPageCount,
        itemCount,
        changedCount,
        cursorVersion: checkpoint.version,
        truncated,
      };
    } catch (error) {
      await dependencies.store.recordCollectionFailure(
        failureCursor(previous, run, stream, attemptedAt, error),
      );
      dependencies.logger?.warn(
        {
          eventType: "repository_ci.collection_failed",
          applicationId: run.applicationId,
          bindingId: binding.id,
          errorCode: mapGitHubErrorCode(error),
        },
        "Repository CI evidence collection failed",
      );
      if (error instanceof NonRetryableAgentError) throw error;
      if (error instanceof GitHubError && !error.retryable)
        throw new NonRetryableAgentError(error.message, { cause: error });
      throw error;
    }
  };
}

export function registerRepositoryCiEvidenceCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  logger: LanternLogger,
): void {
  runtime.register(
    repositoryCiEvidenceCollectionCapability,
    createRepositoryCiEvidenceCollectionHandler({
      connections: new PostgresIntegrationConnectionStore(database.sql),
      store: new PostgresRepositoryCiEvidenceStore(database.sql),
      evidence: new PostgresEvidenceStore(database.sql),
      environment,
      createClient: (accessToken) =>
        new GitHubClient(accessToken, { timeoutMs }),
      logger: logger.child({ component: "repository-ci-evidence-collection" }),
    }),
  );
}

function assertUsableConnection(
  connection: IntegrationConnection | null,
  applicationId: string,
  input: CollectionInput,
): asserts connection is IntegrationConnection & { secretRef: string } {
  if (!connection)
    throw new NonRetryableAgentError(
      "Repository CI evidence connection was not found",
    );
  if (
    connection.scope !== "application" ||
    connection.applicationId !== applicationId
  )
    throw new NonRetryableAgentError(
      "Repository CI evidence connection must belong to the selected application",
    );
  if (
    connection.provider !== githubProvider ||
    connection.accountIdentity !== input.expectedRepositoryIdentity
  )
    throw new NonRetryableAgentError(
      "Repository CI evidence connection identity does not match the request",
    );
  if (
    !connection.enabled ||
    !connection.capabilities.includes(repositoryCiEvidenceCollectionCapability)
  )
    throw new NonRetryableAgentError(
      "Repository CI evidence collection is not granted by the connection",
    );
  if (!connection.grantedScopes.includes(githubRepositoryReadScope))
    throw new NonRetryableAgentError(
      "GitHub connection lacks its repository read scope",
    );
  if (!connection.secretRef)
    throw new NonRetryableAgentError(
      "GitHub connection lacks its installation-token secret reference",
    );
}

function provenanceFor(
  responseSha256: string,
  attemptedAt: Date,
): readonly Provenance[] {
  return [
    {
      kind: "upstream",
      source: "github:rest",
      observedAt: attemptedAt.toISOString(),
      contentSha256: responseSha256,
      revision: githubAdapterRevision,
    },
  ];
}

function buildEvidence(
  run: Run,
  content: Record<string, unknown>,
  observedAt: string,
  responseSha256: string,
  attemptedAt: Date,
  evidenceId: string,
): Evidence {
  return parseCompanyDefinition<Evidence>("Evidence", {
    id: evidenceId,
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: attemptedAt.toISOString(),
    createdBy: { kind: "service", id: "repository-ci-evidence-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId,
    provenance: provenanceFor(responseSha256, attemptedAt),
    source: REPOSITORY_CI_EVIDENCE_SOURCE,
    observedAt,
    content,
    contentSha256: canonicalSha256(content),
    confidence: 1,
    sensitivity: "internal",
    artifactId: null,
    expiresAt: null,
  });
}

async function recordItem(
  store: RepositoryCiEvidenceStore,
  run: Run,
  binding: RepositoryBinding,
  itemType: RepositoryCiItemType,
  externalKey: string,
  evidence: Evidence,
  state: string,
  sourceUpdatedAt: string,
  attemptedAt: Date,
) {
  const item: RepositoryCiItemState = {
    companyId: run.companyId,
    applicationId: run.applicationId,
    repositoryBindingId: binding.id,
    itemType,
    externalKey,
    evidence,
    state,
    sourceUpdatedAt,
    seenAt: attemptedAt.toISOString(),
  };
  return store.recordItem(item);
}

async function recordIssue(
  store: RepositoryCiEvidenceStore,
  run: Run,
  binding: RepositoryBinding,
  issue: GitHubIssue,
  responseSha256: string,
  attemptedAt: Date,
) {
  const content = RepositoryIssueEvidenceContentSchema.parse({
    kind: "repository_issue",
    schemaVersion: "1.0.0",
    provider: githubProvider,
    repositoryId: binding.repositoryId,
    number: issue.number,
    nodeId: issue.node_id,
    state: issue.state,
    title: boundUntrustedRepositoryText(issue.title ?? null),
    bodyText: boundUntrustedRepositoryText(issue.body ?? null),
    sourceUrl: issue.html_url,
    untrusted: true,
  });
  const sourceUpdatedAt = issue.updated_at;
  const evidenceId = deterministicUuid(
    `repository-ci:github:${run.applicationId}:${binding.id}:issue:${String(issue.number)}:${canonicalSha256(content)}`,
  );
  const evidence = buildEvidence(
    run,
    content,
    sourceUpdatedAt,
    responseSha256,
    attemptedAt,
    evidenceId,
  );
  return recordItem(
    store,
    run,
    binding,
    "issue",
    `issue:${String(issue.number)}`,
    evidence,
    issue.state,
    sourceUpdatedAt,
    attemptedAt,
  );
}

async function recordPullRequest(
  store: RepositoryCiEvidenceStore,
  run: Run,
  binding: RepositoryBinding,
  pullRequest: GitHubPullRequest,
  responseSha256: string,
  attemptedAt: Date,
) {
  const state = pullRequest.merged_at ? ("merged" as const) : pullRequest.state;
  const content = RepositoryPullRequestEvidenceContentSchema.parse({
    kind: "repository_pull_request",
    schemaVersion: "1.0.0",
    provider: githubProvider,
    repositoryId: binding.repositoryId,
    number: pullRequest.number,
    nodeId: pullRequest.node_id,
    state,
    draft: pullRequest.draft ?? false,
    baseBranch: pullRequest.base.ref,
    headBranch: pullRequest.head.ref,
    headSha: pullRequest.head.sha,
    mergedAt: pullRequest.merged_at ?? null,
    title: boundUntrustedRepositoryText(pullRequest.title ?? null),
    bodyText: boundUntrustedRepositoryText(pullRequest.body ?? null),
    sourceUrl: pullRequest.html_url,
    untrusted: true,
  });
  const sourceUpdatedAt = pullRequest.updated_at;
  const evidenceId = deterministicUuid(
    `repository-ci:github:${run.applicationId}:${binding.id}:pull_request:${String(pullRequest.number)}:${canonicalSha256(content)}`,
  );
  const evidence = buildEvidence(
    run,
    content,
    sourceUpdatedAt,
    responseSha256,
    attemptedAt,
    evidenceId,
  );
  return recordItem(
    store,
    run,
    binding,
    "pull_request",
    `pull_request:${String(pullRequest.number)}`,
    evidence,
    state,
    sourceUpdatedAt,
    attemptedAt,
  );
}

async function recordReview(
  store: RepositoryCiEvidenceStore,
  run: Run,
  binding: RepositoryBinding,
  pullRequest: GitHubPullRequest,
  review: GitHubReview,
  responseSha256: string,
  attemptedAt: Date,
) {
  const state = normalizeReviewState(review.state);
  const content = RepositoryReviewEvidenceContentSchema.parse({
    kind: "repository_review",
    schemaVersion: "1.0.0",
    provider: githubProvider,
    repositoryId: binding.repositoryId,
    pullRequestNumber: pullRequest.number,
    reviewId: String(review.id),
    state,
    authorLogin: review.user?.login ?? null,
    submittedAt: review.submitted_at ?? null,
    bodyText: boundUntrustedRepositoryText(review.body ?? null),
    sourceUrl: review.html_url,
    untrusted: true,
  });
  const sourceUpdatedAt = review.submitted_at ?? attemptedAt.toISOString();
  const evidenceId = deterministicUuid(
    `repository-ci:github:${run.applicationId}:${binding.id}:review:${String(review.id)}:${canonicalSha256(content)}`,
  );
  const evidence = buildEvidence(
    run,
    content,
    sourceUpdatedAt,
    responseSha256,
    attemptedAt,
    evidenceId,
  );
  return recordItem(
    store,
    run,
    binding,
    "review",
    `review:${String(pullRequest.number)}:${String(review.id)}`,
    evidence,
    state,
    sourceUpdatedAt,
    attemptedAt,
  );
}

function normalizeReviewState(
  raw: string,
): "approved" | "changes_requested" | "commented" | "dismissed" | "pending" {
  const lowered = raw.toLowerCase();
  if (
    lowered === "approved" ||
    lowered === "changes_requested" ||
    lowered === "commented" ||
    lowered === "dismissed" ||
    lowered === "pending"
  )
    return lowered;
  return "commented";
}

/** Commits have no mutable state of their own, so they are recorded as
 * plain, content-addressed evidence with no current-state projection row —
 * a replayed commit is deduplicated by evidence_records' own idempotency. */
async function recordCommit(
  evidenceStore: EvidenceRecorder,
  run: Run,
  binding: RepositoryBinding,
  commit: GitHubCommit,
  attemptedAt: Date,
): Promise<void> {
  const content = RepositoryCommitEvidenceContentSchema.parse({
    kind: "repository_commit",
    schemaVersion: "1.0.0",
    provider: githubProvider,
    repositoryId: binding.repositoryId,
    sha: commit.sha,
    parentShas: commit.parents.map((parent) => parent.sha),
    authorLogin: commit.author?.login ?? null,
    authoredAt: commit.commit.author?.date ?? null,
    message: boundUntrustedRepositoryText(commit.commit.message),
    sourceUrl: commit.html_url,
    untrusted: true,
  });
  const evidenceId = deterministicUuid(
    `repository-ci:github:${run.applicationId}:${binding.id}:commit:${commit.sha}`,
  );
  const evidence = buildEvidence(
    run,
    content,
    commit.commit.author?.date ?? attemptedAt.toISOString(),
    canonicalSha256(commit),
    attemptedAt,
    evidenceId,
  );
  await evidenceStore.record(evidence);
}

/**
 * A check run's identity for current-state purposes is (repository, head
 * sha, workflow, check name), not GitHub's own check_run id, which every
 * rerun mints fresh — so a rerun naturally lands as an "updated" transition
 * of the same row while every individual run/rerun still lands in
 * evidence_records, immutable and unerased. A passing check therefore only
 * matches when repository, head sha, workflow, and check name are all
 * exact.
 */
async function recordCheckRun(
  store: RepositoryCiEvidenceStore,
  run: Run,
  binding: RepositoryBinding,
  checkRun: GitHubCheckRun,
  workflowName: string,
  responseSha256: string,
  attemptedAt: Date,
) {
  const content = RepositoryCheckEvidenceContentSchema.parse({
    kind: "repository_check",
    schemaVersion: "1.0.0",
    provider: githubProvider,
    repositoryId: binding.repositoryId,
    headSha: checkRun.head_sha,
    workflowName,
    checkName: checkRun.name,
    checkRunId: String(checkRun.id),
    attempt: checkRun.run_attempt ?? 1,
    status: checkRun.status,
    conclusion: checkRun.conclusion ?? null,
    startedAt: checkRun.started_at ?? null,
    completedAt: checkRun.completed_at ?? null,
    detailsUrl: checkRun.details_url ?? checkRun.html_url ?? null,
    untrusted: true,
  });
  const sourceUpdatedAt =
    checkRun.completed_at ?? checkRun.started_at ?? attemptedAt.toISOString();
  const evidenceId = deterministicUuid(
    `repository-ci:github:${run.applicationId}:${binding.id}:check_run:${String(checkRun.id)}`,
  );
  const evidence = buildEvidence(
    run,
    content,
    sourceUpdatedAt,
    responseSha256,
    attemptedAt,
    evidenceId,
  );
  const state = checkRun.conclusion ?? checkRun.status;
  return recordItem(
    store,
    run,
    binding,
    "check_run",
    `check_run:${checkRun.head_sha}:${workflowName}:${checkRun.name}`,
    evidence,
    state,
    sourceUpdatedAt,
    attemptedAt,
  );
}

function successCursor(
  previous: CollectionCursor | null,
  run: Run,
  stream: string,
  now: Date,
  freshnessHours: number,
): CollectionCursor {
  const state = { lastCompletedAt: now.toISOString() };
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `collection-cursor:${run.applicationId}:${githubProvider}:${stream}`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? now.toISOString(),
    createdBy: { kind: "service", id: "repository-ci-evidence-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId,
    provenance: [],
    provider: githubProvider,
    stream,
    cursor: state,
    cursorSha256: canonicalSha256(state),
    watermarkAt: now.toISOString(),
    lastAttemptAt: now.toISOString(),
    lastSuccessAt: now.toISOString(),
    freshUntil: new Date(
      now.getTime() + freshnessHours * 3_600_000,
    ).toISOString(),
    status: "healthy",
    errorCode: null,
    errorMessage: null,
    updatedAt: now.toISOString(),
    version: (previous?.version ?? 0) + 1,
  });
}

function failureCursor(
  previous: CollectionCursor | null,
  run: Run,
  stream: string,
  now: Date,
  error: unknown,
): CollectionCursor {
  const state = previous?.cursor ?? {};
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `collection-cursor:${run.applicationId}:${githubProvider}:${stream}`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? now.toISOString(),
    createdBy: { kind: "service", id: "repository-ci-evidence-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId,
    provenance: [],
    provider: githubProvider,
    stream,
    cursor: state,
    cursorSha256: canonicalSha256(state),
    watermarkAt: previous?.watermarkAt ?? null,
    lastAttemptAt: now.toISOString(),
    lastSuccessAt: previous?.lastSuccessAt ?? null,
    freshUntil: previous?.freshUntil ?? null,
    status: "failed",
    errorCode: mapGitHubErrorCode(error),
    errorMessage:
      error instanceof Error
        ? error.message.slice(0, 1_000)
        : "Unknown repository CI evidence collection failure",
    updatedAt: now.toISOString(),
    version: (previous?.version ?? 0) + 1,
  });
}

/** Distinguishes authorization failure, rate limit, timeout, malformed
 * response, and provider outage so operators can tell them apart in the
 * cursor's errorCode without parsing free-text error messages. */
function mapGitHubErrorCode(error: unknown): string {
  if (error instanceof DOMException && error.name === "TimeoutError")
    return "timeout";
  if (error instanceof GitHubError) {
    switch (error.kind) {
      case "authentication":
      case "authorization_scope":
        return "authorization_failure";
      case "not_found":
        return "not_found";
      case "rate_limit":
        return "rate_limited";
      case "integrity":
        return "malformed_response";
      case "network":
      case "outage":
        return "provider_outage";
    }
  }
  return "collection_failed";
}
