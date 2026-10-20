import {
  GitHubIssueAppCredentialsSchema,
  GitHubIssueAuthError,
  GitHubIssueWriteClient,
  GitHubIssueWriteError,
} from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import type { IntegrationConnection } from "@lantern/company-model";
import {
  githubIssueCreateAutonomyProfile,
  githubIssueCreateCapability,
  githubIssueWriteConnectionManifestRevision,
  githubIssueWriteConnectionProvider,
  githubIssueWriteScope,
  type GitHubIssueCreateActionRequest,
} from "@lantern/contracts";
import {
  canonicalJson,
  gitHubIssueCreateRequestSha256,
  parseGitHubIssueCreateActionRequest,
  repositoryBindingConnectionRejection,
} from "@lantern/core";
import {
  GitHubIssueDispatchStateError,
  PostgresGitHubIssueIntentStore,
  PostgresGitHubIssueReceiptStore,
  PostgresIntegrationConnectionStore,
  PostgresRepositoryCiEvidenceStore,
  type DatabaseClient,
  type GitHubIssueDispatchStore,
  type GitHubIssueReceiptStore,
  type IntegrationConnectionStore,
  type RepositoryCiEvidenceStore,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapter,
  type ExternalActionAdapterContext,
  type ExternalActionAdapterRegistry,
} from "./external-action-runtime.js";

const MAX_CREDENTIAL_JSON_BYTES = 40_000;

type SafeFailureCode =
  | "malformed_action"
  | "existing_receipt"
  | "receipt_lookup_failed"
  | "write_connection_unavailable"
  | "write_connection_unauthorized"
  | "write_secret_unavailable"
  | "write_secret_invalid"
  | "dispatch_not_authorized"
  | "dispatch_outcome_unknown"
  | "effect_receipt_failed"
  | "readback_authorization_failed"
  | "readback_mismatch"
  | "readback_failed"
  | "execution_aborted"
  | `github_auth_${GitHubIssueAuthError["code"]}`
  | `github_write_${GitHubIssueWriteError["code"]}`;

type SafeFailure = {
  code: SafeFailureCode;
  outcomeUnknown: boolean;
  statusCode?: number | null;
};

type GitHubIssueActionDependencies = {
  dispatch: Pick<GitHubIssueDispatchStore, "beginDispatch">;
  receipts: Pick<GitHubIssueReceiptStore, "get" | "recordConfirmedEffect">;
  connections: Pick<IntegrationConnectionStore, "get">;
  bindings: Pick<RepositoryCiEvidenceStore, "getBinding">;
  environment: NodeJS.ProcessEnv;
  logger?: LanternLogger;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

type CapturedExecution = {
  applicationId: string;
  companyId: string;
  actionId: string;
  idempotencyKey: string;
  actorKind: string;
  actorId: string;
  leaseId: string;
  attempt: number;
  signal: AbortSignal;
  request: GitHubIssueCreateActionRequest;
  requestSha256: string;
};

/** Register the actual database-backed consumer without resolving secrets at startup. */
export function registerGitHubIssueCreateActionAdapter(
  registry: ExternalActionAdapterRegistry,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  logger: LanternLogger,
): void {
  registry.register(
    githubIssueCreateCapability,
    createGitHubIssueCreateActionAdapter({
      bindings: new PostgresRepositoryCiEvidenceStore(database.sql),
      connections: new PostgresIntegrationConnectionStore(database.sql),
      dispatch: new PostgresGitHubIssueIntentStore(database.sql),
      environment,
      logger,
      receipts: new PostgresGitHubIssueReceiptStore(database.sql),
    }),
    {
      policyAdmission: githubIssueCreateAutonomyProfile,
      retryAfterExpiredLease: false,
      shutdownSafe: false,
    },
  );
}

/** Create the one-shot adapter while keeping tests on the real App client. */
export function createGitHubIssueCreateActionAdapter(
  dependencies: GitHubIssueActionDependencies,
): ExternalActionAdapter {
  return {
    async execute(context) {
      let execution: CapturedExecution | undefined;
      let dispatchCallbackEntered = false;
      try {
        const capturedExecution = captureExecution(context);
        execution = capturedExecution;
        let priorReceipt;
        try {
          priorReceipt = await dependencies.receipts.get(
            execution.applicationId,
            execution.actionId,
          );
        } catch {
          throw safeExecutionFailure({
            code: "receipt_lookup_failed",
            outcomeUnknown: false,
          });
        }
        if (priorReceipt)
          throw safeExecutionFailure({
            code: "existing_receipt",
            outcomeUnknown: true,
          });

        const preparedConnection = await loadWriteConnection(
          dependencies.connections,
          execution,
          execution.request,
        );
        const preparedWriteSecretRef = preparedConnection.secretRef;
        const preparedClient = createClient(
          dependencies,
          loadCredentials(dependencies.environment, preparedWriteSecretRef),
        );
        const prepared = await preparedClient.prepareCreate(
          execution.request,
          execution.signal,
        );
        const effect = await prepared.create(async (beforeDispatch) => {
          dispatchCallbackEntered = true;
          await dependencies.dispatch.beginDispatch({
            applicationId: capturedExecution.applicationId,
            actionId: capturedExecution.actionId,
            requestSha256: capturedExecution.requestSha256,
            dispatchLeaseId: capturedExecution.leaseId,
            attempt: capturedExecution.attempt,
            preparedWriteSecretRef,
            beforeDispatch,
          });
        });

        let receipt;
        try {
          // This historical fact must survive aborts and all later readback failures.
          receipt = await dependencies.receipts.recordConfirmedEffect({
            applicationId: execution.applicationId,
            actionId: execution.actionId,
            dispatchLeaseId: execution.leaseId,
            effect,
          });
        } catch {
          throw safeExecutionFailure({
            code: "effect_receipt_failed",
            outcomeUnknown: true,
          });
        }
        logReceiptRecorded(dependencies.logger, execution, receipt.evidenceId);

        if (execution.signal.aborted)
          throw safeExecutionFailure({
            code: "execution_aborted",
            outcomeUnknown: true,
          });

        try {
          const readbackConnection = await loadAuthorizedReadback(
            dependencies,
            execution,
          );
          const readClient = createClient(
            dependencies,
            loadCredentials(
              dependencies.environment,
              readbackConnection.secretRef,
            ),
          );
          const verifiedEffect = await readClient.readIssue(
            execution.request,
            {
              issueId: receipt.effect.issueId,
              issueNumber: receipt.effect.issueNumber,
            },
            execution.signal,
          );
          if (canonicalJson(verifiedEffect) !== canonicalJson(receipt.effect))
            throw safeExecutionFailure({
              code: "readback_mismatch",
              outcomeUnknown: true,
            });
          logReadbackVerified(
            dependencies.logger,
            execution,
            receipt.evidenceId,
          );
          return {
            response: {
              confirmedEffect: receipt.effect,
              receipt: {
                evidenceId: receipt.evidenceId,
                recordedAt: receipt.recordedAt,
              },
            },
            providerReference: `https://github.com/${execution.request.repository.owner}/${execution.request.repository.name}/issues/${String(receipt.effect.issueNumber)}`,
          };
        } catch (error) {
          if (
            error instanceof ExternalActionExecutionError &&
            error.outcomeUnknown
          )
            throw error;
          const safeCode =
            error instanceof ExternalActionExecutionError
              ? allowedFailureCode(error.code)
              : "readback_failed";
          const statusCode = safeStatusCode(error);
          throw safeExecutionFailure({
            code: safeCode,
            outcomeUnknown: true,
            ...(statusCode !== undefined ? { statusCode } : {}),
          });
        }
      } catch (error) {
        const failure = mapFailure(error, dispatchCallbackEntered);
        if (execution)
          logExecutionFailure(dependencies.logger, execution, failure);
        throw safeExecutionFailure(failure);
      }
    },
  };
}

function captureExecution(
  context: ExternalActionAdapterContext,
): CapturedExecution {
  const signal = context.signal;
  const action = context.action;
  const claim = context.executionClaim;
  let request: GitHubIssueCreateActionRequest;
  try {
    request = parseGitHubIssueCreateActionRequest(action.request);
  } catch {
    throw safeExecutionFailure({
      code: "malformed_action",
      outcomeUnknown: false,
    });
  }
  if (
    action.status !== "executing" ||
    !isUuid(action.id) ||
    !isUuid(action.companyId) ||
    !isUuid(action.applicationId) ||
    action.capability !== githubIssueCreateCapability ||
    action.riskClass !== 3 ||
    action.applicationId !== request.applicationId ||
    action.requestSha256 !== gitHubIssueCreateRequestSha256(request) ||
    !context.idempotencyKey ||
    context.idempotencyKey !== action.idempotencyKey ||
    !claim ||
    !isUuid(claim.leaseId) ||
    !Number.isSafeInteger(claim.attempt) ||
    claim.attempt < 1
  )
    throw safeExecutionFailure({
      code: "malformed_action",
      outcomeUnknown: false,
    });

  return {
    applicationId: action.applicationId,
    companyId: action.companyId,
    actionId: action.id,
    idempotencyKey: action.idempotencyKey,
    actorKind: action.createdBy.kind,
    actorId: action.createdBy.id,
    leaseId: claim.leaseId,
    attempt: claim.attempt,
    signal,
    request,
    requestSha256: action.requestSha256,
  };
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

async function loadWriteConnection(
  connections: Pick<IntegrationConnectionStore, "get">,
  execution: CapturedExecution,
  request: GitHubIssueCreateActionRequest,
): Promise<IntegrationConnection & { secretRef: string }> {
  let connection: IntegrationConnection | null;
  try {
    connection = await connections.get(
      execution.applicationId,
      request.writeConnection.id,
    );
  } catch {
    throw safeExecutionFailure({
      code: "write_connection_unavailable",
      outcomeUnknown: false,
    });
  }
  if (
    connection?.companyId !== execution.companyId ||
    connection.applicationId !== execution.applicationId ||
    connection.scope !== "application" ||
    connection.id !== request.writeConnection.id ||
    connection.provider !== githubIssueWriteConnectionProvider ||
    connection.manifestRevision !==
      githubIssueWriteConnectionManifestRevision ||
    !connection.enabled ||
    connection.accountIdentity !== request.repository.repositoryIdentity ||
    !connection.capabilities.includes(githubIssueCreateCapability) ||
    !connection.grantedScopes.includes(githubIssueWriteScope) ||
    !connection.secretRef
  )
    throw safeExecutionFailure({
      code: "write_connection_unauthorized",
      outcomeUnknown: false,
    });
  return connection as IntegrationConnection & { secretRef: string };
}

function loadCredentials(environment: NodeJS.ProcessEnv, secretRef: string) {
  try {
    const secret = resolveSecret(environment, {
      name: secretRef,
      maxBytes: MAX_CREDENTIAL_JSON_BYTES,
    }).reveal();
    const parsed = GitHubIssueAppCredentialsSchema.safeParse(
      JSON.parse(secret),
    );
    if (!parsed.success) throw new Error();
    return parsed.data;
  } catch (error) {
    throw safeExecutionFailure({
      code:
        error instanceof SecretResolutionError
          ? "write_secret_unavailable"
          : "write_secret_invalid",
      outcomeUnknown: false,
    });
  }
}

function createClient(
  dependencies: GitHubIssueActionDependencies,
  credentials: ReturnType<typeof GitHubIssueAppCredentialsSchema.parse>,
): GitHubIssueWriteClient {
  try {
    return new GitHubIssueWriteClient(credentials, {
      ...(dependencies.fetchImpl ? { fetchImpl: dependencies.fetchImpl } : {}),
      ...(dependencies.now ? { now: dependencies.now } : {}),
    });
  } catch {
    throw safeExecutionFailure({
      code: "write_secret_invalid",
      outcomeUnknown: false,
    });
  }
}

async function loadAuthorizedReadback(
  dependencies: GitHubIssueActionDependencies,
  execution: CapturedExecution,
): Promise<IntegrationConnection & { secretRef: string }> {
  const request = execution.request;
  let binding;
  try {
    binding = await dependencies.bindings.getBinding(
      execution.applicationId,
      request.repository.bindingId,
    );
  } catch {
    throw safeExecutionFailure({
      code: "readback_authorization_failed",
      outcomeUnknown: true,
    });
  }
  if (
    binding?.companyId !== execution.companyId ||
    binding.applicationId !== execution.applicationId ||
    binding.id !== request.repository.bindingId ||
    binding.provider !== "github" ||
    !binding.enabled ||
    binding.version !== request.repository.version ||
    binding.connectionId !== request.repository.readConnectionId ||
    binding.repositoryIdentity !== request.repository.repositoryIdentity ||
    binding.owner !== request.repository.owner ||
    binding.name !== request.repository.name ||
    !binding.allowedBaseBranches.includes(request.repository.baseBranch)
  )
    throw safeExecutionFailure({
      code: "readback_authorization_failed",
      outcomeUnknown: true,
    });

  let readConnection: IntegrationConnection | null;
  try {
    readConnection = await dependencies.connections.get(
      execution.applicationId,
      binding.connectionId,
    );
  } catch {
    throw safeExecutionFailure({
      code: "readback_authorization_failed",
      outcomeUnknown: true,
    });
  }
  if (
    readConnection?.companyId !== execution.companyId ||
    readConnection.id !== request.repository.readConnectionId ||
    repositoryBindingConnectionRejection(
      readConnection,
      execution.applicationId,
      request.repository.repositoryIdentity,
    ) !== null
  )
    throw safeExecutionFailure({
      code: "readback_authorization_failed",
      outcomeUnknown: true,
    });

  // Reload the current write binding and credentials for an actual GitHub App read.
  return await loadWriteConnection(
    dependencies.connections,
    execution,
    request,
  ).catch(() => {
    throw safeExecutionFailure({
      code: "readback_authorization_failed",
      outcomeUnknown: true,
    });
  });
}

function mapFailure(
  error: unknown,
  dispatchCallbackEntered: boolean,
): SafeFailure {
  if (error instanceof ExternalActionExecutionError)
    return {
      code: allowedFailureCode(error.code),
      outcomeUnknown: error.outcomeUnknown,
    };
  if (dispatchCallbackEntered && error instanceof GitHubIssueDispatchStateError)
    return { code: "dispatch_not_authorized", outcomeUnknown: false };
  if (dispatchCallbackEntered) {
    if (
      error instanceof GitHubIssueWriteError ||
      error instanceof GitHubIssueAuthError
    )
      return {
        code: dependencyFailureCode(error),
        outcomeUnknown: true,
        statusCode: error.statusCode,
      };
    return { code: "dispatch_outcome_unknown", outcomeUnknown: true };
  }
  if (
    error instanceof GitHubIssueWriteError ||
    error instanceof GitHubIssueAuthError
  )
    return {
      code: dependencyFailureCode(error),
      outcomeUnknown: false,
      statusCode: error.statusCode,
    };
  if (error instanceof SecretResolutionError)
    return { code: "write_secret_unavailable", outcomeUnknown: false };
  return { code: "dispatch_not_authorized", outcomeUnknown: false };
}

function allowedFailureCode(code: string): SafeFailureCode {
  const candidates: readonly SafeFailureCode[] = [
    "malformed_action",
    "existing_receipt",
    "receipt_lookup_failed",
    "write_connection_unavailable",
    "write_connection_unauthorized",
    "write_secret_unavailable",
    "write_secret_invalid",
    "dispatch_not_authorized",
    "dispatch_outcome_unknown",
    "effect_receipt_failed",
    "readback_authorization_failed",
    "readback_mismatch",
    "readback_failed",
    "execution_aborted",
    "github_auth_invalid_credentials",
    "github_auth_invalid_scope",
    "github_auth_invalid_private_key",
    "github_auth_invalid_clock",
    "github_auth_aborted",
    "github_auth_timeout",
    "github_auth_network_error",
    "github_auth_provider_rejected",
    "github_auth_invalid_provider_response",
    "github_write_invalid_request",
    "github_write_invalid_clock",
    "github_write_authorization_failed",
    "github_write_already_dispatched",
    "github_write_aborted",
    "github_write_timeout",
    "github_write_network_error",
    "github_write_provider_rejected",
    "github_write_invalid_provider_response",
  ];
  return candidates.includes(code as SafeFailureCode)
    ? (code as SafeFailureCode)
    : "dispatch_outcome_unknown";
}

function dependencyFailureCode(
  error: GitHubIssueAuthError | GitHubIssueWriteError,
): SafeFailureCode {
  return error instanceof GitHubIssueAuthError
    ? `github_auth_${error.code}`
    : `github_write_${error.code}`;
}

function safeStatusCode(error: unknown): number | null | undefined {
  if (
    error instanceof GitHubIssueWriteError ||
    error instanceof GitHubIssueAuthError
  )
    return error.statusCode;
  return undefined;
}

function safeExecutionFailure(
  failure: SafeFailure,
): ExternalActionExecutionError {
  const message = failure.outcomeUnknown
    ? "GitHub issue outcome requires reconciliation"
    : "GitHub issue execution was refused";
  return new ExternalActionExecutionError(
    message,
    failure.code,
    false,
    failure.outcomeUnknown,
  );
}

function logReceiptRecorded(
  logger: LanternLogger | undefined,
  execution: CapturedExecution,
  evidenceId: string,
): void {
  logger?.info(
    {
      eventType: "github_issue.effect_receipt_recorded",
      companyId: execution.companyId,
      applicationId: execution.applicationId,
      actionId: execution.actionId,
      actor: { kind: execution.actorKind, id: execution.actorId },
      evidenceId,
    },
    "GitHub issue effect receipt recorded",
  );
}

function logReadbackVerified(
  logger: LanternLogger | undefined,
  execution: CapturedExecution,
  evidenceId: string,
): void {
  logger?.info(
    {
      eventType: "github_issue.readback_verified",
      companyId: execution.companyId,
      applicationId: execution.applicationId,
      actionId: execution.actionId,
      actor: { kind: execution.actorKind, id: execution.actorId },
      evidenceId,
    },
    "GitHub issue readback verified",
  );
}

function logExecutionFailure(
  logger: LanternLogger | undefined,
  execution: CapturedExecution,
  failure: SafeFailure,
): void {
  logger?.warn(
    {
      eventType: failure.outcomeUnknown
        ? "github_issue.reconciliation_required"
        : "github_issue.execution_refused",
      companyId: execution.companyId,
      applicationId: execution.applicationId,
      actionId: execution.actionId,
      actor: { kind: execution.actorKind, id: execution.actorId },
      errorCode: failure.code,
      ...(failure.statusCode !== undefined
        ? { statusCode: failure.statusCode }
        : {}),
    },
    failure.outcomeUnknown
      ? "GitHub issue execution requires reconciliation"
      : "GitHub issue execution was refused",
  );
}
