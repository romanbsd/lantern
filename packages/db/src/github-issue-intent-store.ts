import {
  parseCompanyDefinition,
  type ExternalAction,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  CapabilityActionPreviewSchema,
  GitHubIssueCreateProposalInputSchema,
  IntegrationSecretRefSchema,
  githubIssueCreateCapability,
  githubIssueCreateActionKind,
  githubIssueCreateAdapterRevision,
  githubIssueWriteConnectionManifestRevision,
  githubIssueWriteConnectionProvider,
  githubIssueWriteScope,
  githubIssueContentBodySeparator,
  repositoryCiEvidenceCollectionCapability,
  githubProvider,
  type GitHubIssueCreateActionRequest,
  type GitHubIssueCreateProposalInput,
} from "@lantern/contracts";
import {
  addEvidenceDiagnostic,
  buildGitHubIssueContent,
  buildGitHubIssueCreateActionRequest,
  canonicalJson,
  canonicalSha256,
  evaluateCapabilityAutonomy,
  gitHubIssueCreateRequestSha256,
  hydrateEvidence,
  parseGitHubIssueCreateActionRequest,
  repositoryBindingConnectionRejection,
} from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { insertCompanyEvent } from "./company-event-store.js";
import {
  ExternalActionApprovalStateError,
  ExternalActionConflictError,
  findExternalActionByIdempotencyKeyInTransaction,
  lockExternalActionProposalKey,
  proposeExternalActionInTransaction,
} from "./external-action-store.js";
import {
  lockKill,
  lockTuple,
  readCapabilityAutonomyContext,
} from "./capability-autonomy-store.js";
import { readConnectionForShareWithSql } from "./integration-connection-store.js";
import {
  readRoadmapIssueSourceInTransaction,
  RoadmapItemNotFoundError,
} from "./product-roadmap-decision-store.js";
import { roadmapAdmissionReasons } from "./feedback-roadmap-admission.js";
import {
  readRepositoryBindingForShareInTransaction,
  RepositoryBindingNotFoundError,
} from "./repository-ci-evidence-store.js";

export type GitHubIssueIntentBuildContext = {
  readonly companyId: string;
  readonly idempotencyKey: string;
  readonly request: GitHubIssueCreateActionRequest;
  readonly requestSha256: string;
  readonly createdAt: string;
};

export type GitHubIssueIntentActionBuilder = (
  context: GitHubIssueIntentBuildContext,
) => ExternalAction;

export interface GitHubIssueIntentStore {
  propose(
    applicationId: string,
    rawProposalInput: unknown,
    buildAction: GitHubIssueIntentActionBuilder,
  ): Promise<ExternalAction>;
}

export class GitHubIssueIntentAdmissionError extends Error {
  override readonly name = "GitHubIssueIntentAdmissionError";
}

type IntentRow = {
  application_id: string;
  binding_id: string;
  roadmap_item_id: string;
  marker: string;
  active_action_id: string;
  dispatch_started_at: Date | null;
  dispatch_action_id: string | null;
  dispatch_lease_id: string | null;
  dispatch_request_sha256: string | null;
};

type WriteConnectionRow = {
  id: string;
  company_id: string;
  application_id: string | null;
  scope: string;
  provider: string;
  capabilities: unknown;
  secret_ref: string | null;
  granted_scopes: unknown;
  account_identity: string;
  manifest_revision: string;
  enabled: boolean;
  version: number;
};

type CurrentAdmission = {
  companyId: string;
  request: GitHubIssueCreateActionRequest;
  requestSha256: string;
  createdAt: string;
  policyRevisionId: string;
  disposition: string;
  reasons: readonly string[];
  evidenceIds: readonly string[];
  intent: IntentRow | null;
};

export class PostgresGitHubIssueIntentStore implements GitHubIssueIntentStore {
  constructor(private readonly sql: Sql) {}

  async propose(
    rawApplicationId: string,
    rawProposalInput: unknown,
    buildAction: GitHubIssueIntentActionBuilder,
  ): Promise<ExternalAction> {
    const applicationId = ApplicationIdSchema.parse(
      rawApplicationId.toLowerCase(),
    );
    const input = GitHubIssueCreateProposalInputSchema.parse(rawProposalInput);
    const content = buildGitHubIssueContent({
      applicationId,
      bindingId: input.bindingId,
      roadmapItemId: input.roadmapItemId,
      title: input.title,
      body: input.body,
    });
    const idempotencyKey = `github-issue:${canonicalSha256({ requestId: input.requestId })}`;

    return this.sql.begin(async (transaction) => {
      await lockExternalActionProposalKey(
        transaction,
        applicationId,
        githubIssueCreateCapability,
        idempotencyKey,
      );
      const historical = await findExternalActionByIdempotencyKeyInTransaction(
        transaction,
        applicationId,
        githubIssueCreateCapability,
        idempotencyKey,
      );
      if (historical) return replayOrConflict(historical, input);

      const current = await readCurrentAdmission(transaction, {
        applicationId,
        content,
        writeConnectionId: input.writeConnectionId,
        baseBranch: input.baseBranch,
      });
      const trustedContext: GitHubIssueIntentBuildContext = {
        companyId: current.companyId,
        idempotencyKey,
        request: structuredClone(current.request),
        requestSha256: current.requestSha256,
        createdAt: current.createdAt,
      };
      const buildContext: GitHubIssueIntentBuildContext = {
        ...trustedContext,
        request: structuredClone(trustedContext.request),
      };
      const rawAction = buildAction(buildContext);
      if (
        rawAction !== null &&
        typeof rawAction === "object" &&
        "then" in rawAction &&
        typeof rawAction.then === "function"
      )
        throw new GitHubIssueIntentAdmissionError(
          "GitHub issue action builder must be synchronous",
        );
      const action = validateBuiltAction(
        rawAction,
        trustedContext,
        trustedContext.request,
      );

      return proposeExternalActionInTransaction(
        transaction,
        action,
        null,
        async (lockedTransaction) => {
          await reserveIntent(lockedTransaction, current, action);
          await insertCompanyEvent(lockedTransaction, {
            companyId: current.companyId,
            applicationId,
            runId: null,
            eventType: "github_issue.proposal_admitted",
            aggregateType: "external_action",
            aggregateId: action.id,
            idempotencyKey: `${idempotencyKey}:admitted`,
            payload: {
              actionId: action.id,
              requestSha256: current.requestSha256,
              policyRevisionId: current.policyRevisionId,
              disposition: current.disposition,
              reasons: current.reasons,
              evidenceIds: current.evidenceIds,
            },
            occurredAt: current.createdAt,
          });
        },
      );
    });
  }
}

/** Called by the external-action resolver before its action-row lock. */
export async function guardApprovalInTransaction(
  transaction: TransactionSql,
  action: Readonly<ExternalAction>,
  status: "approved" | "rejected",
): Promise<void> {
  if (
    status === "rejected" ||
    action.capability !== githubIssueCreateCapability
  )
    return;

  let request: GitHubIssueCreateActionRequest;
  try {
    request = parseGitHubIssueCreateActionRequest(action.request);
    if (
      action.applicationId !== request.applicationId ||
      action.riskClass !== 3 ||
      action.approvalId === null ||
      gitHubIssueCreateRequestSha256(request) !== action.requestSha256
    )
      throw new Error("stored action identity mismatch");
  } catch (error) {
    throw new ExternalActionApprovalStateError(
      "GitHub issue action request is invalid for approval",
      { cause: error },
    );
  }

  let current: CurrentAdmission;
  try {
    current = await readCurrentAdmission(transaction, {
      applicationId: action.applicationId,
      content: request.content,
      writeConnectionId: request.writeConnection.id,
      baseBranch: request.repository.baseBranch,
    });
  } catch (error) {
    if (
      error instanceof GitHubIssueIntentAdmissionError ||
      error instanceof RoadmapItemNotFoundError ||
      error instanceof RepositoryBindingNotFoundError
    )
      throw new ExternalActionApprovalStateError(
        "GitHub issue approval no longer matches current intent and policy",
        { cause: error },
      );
    throw error;
  }
  if (
    canonicalJson(current.request) !== canonicalJson(request) ||
    current.requestSha256 !== action.requestSha256 ||
    !current.intent ||
    current.intent.active_action_id !== action.id ||
    current.intent.dispatch_started_at !== null ||
    current.companyId !== action.companyId
  )
    throw new ExternalActionApprovalStateError(
      "GitHub issue approval no longer matches current intent and policy",
    );

  await insertCompanyEvent(transaction, {
    companyId: action.companyId,
    applicationId: action.applicationId,
    runId: null,
    eventType: "github_issue.approval_admitted",
    aggregateType: "external_action",
    aggregateId: action.id,
    idempotencyKey: `${action.idempotencyKey}:approval-admitted`,
    payload: {
      actionId: action.id,
      requestSha256: action.requestSha256,
      policyRevisionId: current.policyRevisionId,
      disposition: current.disposition,
      reasons: current.reasons,
      evidenceIds: current.evidenceIds,
    },
    occurredAt: current.createdAt,
  });
}

function replayOrConflict(
  action: ExternalAction,
  input: GitHubIssueCreateProposalInput,
): ExternalAction {
  let request: GitHubIssueCreateActionRequest;
  try {
    request = parseGitHubIssueCreateActionRequest(action.request);
    if (gitHubIssueCreateRequestSha256(request) !== action.requestSha256)
      throw new Error("stored request digest mismatch");
  } catch (error) {
    throw new ExternalActionConflictError(
      `Stored GitHub issue proposal is invalid: ${error instanceof Error ? error.message : "invalid request"}`,
    );
  }
  const suffix = `${githubIssueContentBodySeparator}${request.content.marker}`;
  const rawBody = request.content.body.slice(0, -suffix.length);
  if (
    request.content.body !== `${rawBody}${suffix}` ||
    request.content.bindingId !== input.bindingId.toLowerCase() ||
    request.content.roadmapItemId !== input.roadmapItemId.toLowerCase() ||
    request.writeConnection.id !== input.writeConnectionId.toLowerCase() ||
    request.repository.baseBranch !== input.baseBranch ||
    request.content.title !== input.title ||
    rawBody !== input.body
  )
    throw new ExternalActionConflictError(
      "GitHub issue idempotency key was reused for different proposal inputs",
    );
  return action;
}

function validateBuiltAction(
  raw: ExternalAction,
  context: GitHubIssueIntentBuildContext,
  request: GitHubIssueCreateActionRequest,
): ExternalAction {
  let action: ExternalAction;
  try {
    action = parseCompanyDefinition<ExternalAction>("ExternalAction", raw);
  } catch (error) {
    throw new GitHubIssueIntentAdmissionError(
      "GitHub issue action builder returned an invalid action",
      { cause: error },
    );
  }
  let parsedRequest: GitHubIssueCreateActionRequest;
  try {
    parsedRequest = parseGitHubIssueCreateActionRequest(action.request);
  } catch (error) {
    throw new GitHubIssueIntentAdmissionError(
      "GitHub issue action builder returned an invalid request",
      { cause: error },
    );
  }
  if (
    action.companyId !== context.companyId ||
    action.applicationId !== request.applicationId ||
    action.capability !== githubIssueCreateCapability ||
    action.riskClass !== 3 ||
    action.status !== "pending_approval" ||
    action.approvalId === null ||
    action.idempotencyKey !== context.idempotencyKey ||
    action.createdAt !== context.createdAt ||
    action.requestSha256 !== context.requestSha256 ||
    gitHubIssueCreateRequestSha256(parsedRequest) !== context.requestSha256 ||
    canonicalJson(parsedRequest) !== canonicalJson(request)
  )
    throw new GitHubIssueIntentAdmissionError(
      "GitHub issue action builder changed its trusted proposal context",
    );
  return action;
}

async function readCurrentAdmission(
  transaction: TransactionSql,
  input: {
    applicationId: string;
    content: ReturnType<typeof buildGitHubIssueContent>;
    writeConnectionId: string;
    baseBranch: string;
  },
): Promise<CurrentAdmission> {
  await lockTuple(
    transaction,
    input.applicationId,
    githubIssueCreateCapability,
    githubIssueCreateActionKind,
  );
  await lockKill(transaction, input.applicationId, githubIssueCreateCapability);
  const [stop] = await transaction<{ stopped: boolean }[]>`
    SELECT stopped FROM platform_emergency_stop WHERE singleton FOR SHARE
  `;
  const [application] = await transaction<
    { company_id: string; status: string }[]
  >`
    SELECT company_id::text, status FROM applications
     WHERE id = ${input.applicationId} FOR SHARE
  `;
  const [controls] = await transaction<
    { external_actions_enabled: boolean; publishing_enabled: boolean }[]
  >`
    SELECT external_actions_enabled, publishing_enabled
      FROM application_controls
     WHERE application_id = ${input.applicationId} FOR SHARE
  `;
  if (!application)
    throw new GitHubIssueIntentAdmissionError("Application was not found");

  const marker = input.content.marker;
  await transaction`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${`github-issue-intent:${marker}`}, 0)
    )
  `;
  const intentRows = await transaction<IntentRow[]>`
    SELECT application_id::text, binding_id::text, roadmap_item_id::text,
           marker, active_action_id::text, dispatch_started_at,
           dispatch_action_id::text, dispatch_lease_id::text,
           dispatch_request_sha256
      FROM github_issue_intents
     WHERE marker = ${marker}
     FOR UPDATE
  `;
  const intent = intentRows[0] ?? null;
  const source = await readRoadmapIssueSourceInTransaction(
    transaction,
    input.applicationId,
    input.content.roadmapItemId,
  );
  if (!source) throw new RoadmapItemNotFoundError("Roadmap item was not found");
  const decision = source.activeDecision;
  if (
    !decision ||
    decision.applicationId !== input.applicationId ||
    decision.roadmapItemId !== source.item.id ||
    decision.action !== "commit" ||
    decision.verdict !== "accepted"
  )
    throw new GitHubIssueIntentAdmissionError(
      "Roadmap item has no current accepted commit decision",
    );
  const admissionReasons = await roadmapAdmissionReasons(
    transaction,
    source.item,
    decision.citedEvidenceId,
    "commit",
  );
  if (admissionReasons.length > 0)
    throw new GitHubIssueIntentAdmissionError(
      `Roadmap item is not currently admissible: ${admissionReasons.join(", ")}`,
    );

  const binding = await readRepositoryBindingForShareInTransaction(
    transaction,
    input.applicationId,
    input.content.bindingId,
  );
  if (!binding)
    throw new RepositoryBindingNotFoundError(
      "Repository binding was not found",
    );
  if (
    binding.companyId !== application.company_id ||
    binding.applicationId !== input.applicationId ||
    !binding.enabled ||
    binding.provider !== githubProvider ||
    binding.connectionId === input.writeConnectionId ||
    !binding.capabilities.includes(repositoryCiEvidenceCollectionCapability) ||
    !binding.allowedBaseBranches.includes(input.baseBranch)
  )
    throw new GitHubIssueIntentAdmissionError(
      "Repository binding does not authorize this issue proposal",
    );

  let readConnection: Awaited<
    ReturnType<typeof readConnectionForShareWithSql>
  > = null;
  let writeConnection: WriteConnectionRow | null = null;
  for (const connectionId of [
    binding.connectionId,
    input.writeConnectionId,
  ].sort()) {
    if (connectionId === binding.connectionId) {
      readConnection = await readConnectionForShareWithSql(
        transaction,
        input.applicationId,
        connectionId,
      );
    } else {
      const rows = await transaction<WriteConnectionRow[]>`
        SELECT id::text, company_id::text, application_id::text, scope,
               provider, capabilities, secret_ref, granted_scopes,
               account_identity, manifest_revision, enabled, version
          FROM integration_connections
         WHERE id = ${connectionId}
           AND company_id = ${application.company_id}
           AND application_id = ${input.applicationId}
         FOR SHARE
      `;
      writeConnection = rows[0] ?? null;
    }
  }
  if (
    !readConnection ||
    repositoryBindingConnectionRejection(
      readConnection,
      input.applicationId,
      binding.repositoryIdentity,
    ) !== null ||
    readConnection.id !== binding.connectionId ||
    !writeConnection ||
    !isAuthorizedWriteConnection(
      writeConnection,
      application.company_id,
      input.applicationId,
      binding.repositoryIdentity,
    )
  )
    throw new GitHubIssueIntentAdmissionError(
      "Repository read or issue write connection is not currently authorized",
    );

  const evidenceRows = source.item.feedbackProposal
    ? await transaction<Array<{ id: string }>>`
        SELECT DISTINCT source.evidence_id::text AS id
          FROM support_product_materializations materialization
          JOIN support_product_signal_cluster_evidence source
            ON source.application_id = materialization.application_id
           AND source.cluster_id = materialization.cluster_id
         WHERE materialization.application_id = ${input.applicationId}
           AND materialization.feedback_id = ${source.item.feedbackProposal.feedbackId}
         ORDER BY id
      `
    : [];
  const evidenceIds = [
    ...new Set([
      source.item.originEvidenceId,
      decision.citedEvidenceId,
      ...evidenceRows.map((row) => row.id),
    ]),
  ].sort();
  const [clock] = await transaction<{ now: Date }[]>`
    SELECT clock_timestamp() AS now
  `;
  if (!clock)
    throw new GitHubIssueIntentAdmissionError("Admission clock unavailable");
  const createdAt = clock.now.toISOString();
  const currentRequest = buildGitHubIssueCreateActionRequest({
    schemaVersion: "1.0.0",
    kind: githubIssueCreateActionKind,
    provider: githubProvider,
    adapterRevision: githubIssueCreateAdapterRevision,
    applicationId: input.applicationId,
    content: input.content,
    repository: {
      bindingId: binding.id,
      version: binding.version,
      readConnectionId: readConnection.id,
      repositoryIdentity: binding.repositoryIdentity,
      owner: binding.owner,
      name: binding.name,
      baseBranch: input.baseBranch,
    },
    decision: {
      id: decision.id,
      requestSha256: decision.requestSha256,
      citedEvidenceId: decision.citedEvidenceId,
      policyVersion: decision.policyVersion,
    },
    writeConnection: {
      id: writeConnection.id,
      version: writeConnection.version,
      manifestRevision: githubIssueWriteConnectionManifestRevision,
      accountIdentity: writeConnection.account_identity,
    },
  });
  const requestSha256 = gitHubIssueCreateRequestSha256(currentRequest);
  const context = await readCapabilityAutonomyContext(
    transaction,
    input.applicationId,
    githubIssueCreateCapability,
    githubIssueCreateActionKind,
    { asOf: createdAt, evidenceIds },
  );
  if (!context)
    throw new GitHubIssueIntentAdmissionError("Autonomy context was not found");
  const preview = CapabilityActionPreviewSchema.parse({
    capability: githubIssueCreateCapability,
    actionType: githubIssueCreateActionKind,
    impactClass: "external_mutation",
    riskClass: 3,
    reversible: false,
    proposedSpendMicros: "0",
    audienceClass: "public",
    audienceSize: 0,
    evidence: evidenceIds.map((id) => ({ id })),
  });
  const { proposal, snapshot } = hydrateEvidence(
    input.applicationId,
    preview,
    context,
    createdAt,
  );
  const evaluation = evaluateCapabilityAutonomy({
    applicationId: input.applicationId,
    proposal,
    activeRevisions: context.activeRevisions,
    capabilityKilled: context.capabilityKilled,
    applicationControls: {
      externalActionsEnabled:
        context.externalActionsEnabled &&
        controls?.external_actions_enabled === true &&
        application.status === "active",
    },
    platformEmergencyStop: stop?.stopped ?? true,
  });
  addEvidenceDiagnostic(evaluation, snapshot);
  if (
    !controls?.external_actions_enabled ||
    !controls.publishing_enabled ||
    application.status !== "active" ||
    stop?.stopped !== false ||
    context.capabilityKilled ||
    evaluation.disposition === "deny"
  )
    throw new GitHubIssueIntentAdmissionError(
      `GitHub issue proposal was denied: ${evaluation.reasons.join(", ")}`,
    );
  const policyRevisionId = evaluation.policyRevisionId;
  if (!policyRevisionId)
    throw new GitHubIssueIntentAdmissionError(
      "GitHub issue proposal has no active policy revision",
    );
  return {
    companyId: application.company_id,
    request: currentRequest,
    requestSha256,
    createdAt,
    policyRevisionId,
    disposition: evaluation.disposition,
    reasons: evaluation.reasons,
    evidenceIds,
    intent,
  };
}

async function reserveIntent(
  transaction: TransactionSql,
  current: CurrentAdmission,
  action: ExternalAction,
): Promise<void> {
  const prior = current.intent;
  if (prior) {
    if (prior.dispatch_started_at !== null)
      throw new GitHubIssueIntentAdmissionError(
        "GitHub issue intent has an irreversible dispatch fence",
      );
    const priorRows = await transaction<Array<{ status: string }>>`
      SELECT status FROM external_actions
       WHERE application_id = ${action.applicationId}
         AND id = ${prior.active_action_id}
       FOR UPDATE
    `;
    if (priorRows[0]?.status !== "rejected")
      throw new GitHubIssueIntentAdmissionError(
        "An unresolved GitHub issue action already owns this intent",
      );
    const updated = await transaction<{ application_id: string }[]>`
      UPDATE github_issue_intents
         SET active_action_id = ${action.id}
       WHERE application_id = ${action.applicationId}
         AND binding_id = ${prior.binding_id}
         AND roadmap_item_id = ${prior.roadmap_item_id}
      RETURNING application_id::text
    `;
    if (updated.length !== 1)
      throw new GitHubIssueIntentAdmissionError(
        "GitHub issue intent changed before it could be replaced",
      );
    return;
  }
  await transaction`
    INSERT INTO github_issue_intents (
      application_id, binding_id, roadmap_item_id, marker, active_action_id
    ) VALUES (
      ${action.applicationId}, ${current.request.content.bindingId},
      ${current.request.content.roadmapItemId},
      ${current.request.content.marker}, ${action.id}
    )
  `;
}

function isAuthorizedWriteConnection(
  connection: WriteConnectionRow,
  companyId: string,
  applicationId: string,
  repositoryIdentity: string,
): boolean {
  const capabilities = stringArray(connection.capabilities);
  const scopes = stringArray(connection.granted_scopes);
  return (
    connection.company_id === companyId &&
    connection.application_id === applicationId &&
    connection.scope === "application" &&
    connection.enabled &&
    connection.provider === githubIssueWriteConnectionProvider &&
    connection.manifest_revision ===
      githubIssueWriteConnectionManifestRevision &&
    connection.account_identity === repositoryIdentity &&
    capabilities?.length === 1 &&
    capabilities[0] === githubIssueCreateCapability &&
    scopes?.length === 1 &&
    scopes[0] === githubIssueWriteScope &&
    Number.isSafeInteger(connection.version) &&
    connection.version > 0 &&
    connection.secret_ref !== null &&
    IntegrationSecretRefSchema.safeParse(connection.secret_ref).success
  );
}

function stringArray(value: unknown): readonly string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : null;
}
