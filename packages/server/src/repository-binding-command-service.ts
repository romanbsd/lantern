import {
  ApplicationIdSchema,
  RepositoryBindingCreateRequestSchema,
  RepositoryBindingEnabledRequestSchema,
  RepositoryBindingIdSchema,
  RepositoryBindingUpdateRequestSchema,
  githubProvider,
  parseGitHubRepositoryIdentity,
  repositoryCiEvidenceCollectionCapability,
  type RepositoryBindingCreateRequest,
  type RepositoryBindingEnabledRequest,
  type RepositoryBindingUpdateRequest,
} from "@lantern/contracts";
import {
  ApplicationNotFoundError,
  canonicalSha256,
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  type ApplicationStore,
  type IntegrationConnectionStore,
  type RepositoryBindingMutationResult,
  type RepositoryCiEvidenceStore,
} from "@lantern/db";
import { repositoryBindingConnectionRejection } from "@lantern/core";
export { repositoryBindingConnectionRejection } from "@lantern/core";
import type { AuditRecorder } from "@lantern/observability";
import type { Sql } from "postgres";

type BindingStore = Pick<
  RepositoryCiEvidenceStore,
  "createBinding" | "updateBindingPolicy" | "setBindingEnabled" | "getBinding"
>;

/**
 * Authoritative entry point for operator/agent repository-binding mutations.
 * HTTP and Payload relays call this service; they never touch the store.
 */
export class RepositoryBindingCommandService {
  constructor(
    private readonly applications: Pick<ApplicationStore, "companyId">,
    /** Connection reads scoped to the mutation's transaction. */
    private readonly connectionsIn: (
      transaction: Sql,
    ) => Pick<IntegrationConnectionStore, "get">,
    private readonly store: BindingStore,
    private readonly audit: AuditRecorder,
  ) {}

  async createBinding(
    rawApplicationId: string,
    raw: RepositoryBindingCreateRequest,
    actorId: string,
  ): Promise<RepositoryBindingMutationResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const { requestId, ...request } =
      RepositoryBindingCreateRequestSchema.parse(raw);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId)
      throw new ApplicationNotFoundError(
        `Application ${applicationId} not found`,
      );
    const result = await this.store.createBinding(
      {
        applicationId,
        requestId,
        requestSha256: canonicalSha256({
          operation: "create",
          applicationId,
          ...request,
        }),
        actorId,
        companyId,
        provider: githubProvider,
        connectionId: request.connectionId,
        repositoryIdentity: request.repositoryIdentity,
        repositoryId: parseGitHubRepositoryIdentity(request.repositoryIdentity)
          .repositoryId,
        owner: request.owner,
        name: request.name,
        allowedBaseBranches: request.allowedBaseBranches,
        allowedWorkflows: request.allowedWorkflows,
        issueProject: request.issueProject,
        capabilities: [repositoryCiEvidenceCollectionCapability],
      },
      (transaction) =>
        this.requireEligibleConnection(
          transaction,
          applicationId,
          request.connectionId,
          request.repositoryIdentity,
        ),
    );
    await this.record(
      "repository_ci.binding.created",
      result,
      requestId,
      actorId,
    );
    return result;
  }

  async updateBinding(
    rawApplicationId: string,
    rawBindingId: string,
    raw: RepositoryBindingUpdateRequest,
    actorId: string,
  ): Promise<RepositoryBindingMutationResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const bindingId = RepositoryBindingIdSchema.parse(rawBindingId);
    const { requestId, expectedVersion, ...policy } =
      RepositoryBindingUpdateRequestSchema.parse(raw);
    const result = await this.store.updateBindingPolicy({
      applicationId,
      bindingId,
      requestId,
      requestSha256: canonicalSha256({
        operation: "update",
        applicationId,
        bindingId,
        expectedVersion,
        ...policy,
      }),
      actorId,
      expectedVersion,
      policy,
    });
    await this.record(
      "repository_ci.binding.updated",
      result,
      requestId,
      actorId,
    );
    return result;
  }

  async setBindingEnabled(
    rawApplicationId: string,
    rawBindingId: string,
    raw: RepositoryBindingEnabledRequest,
    actorId: string,
  ): Promise<RepositoryBindingMutationResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const bindingId = RepositoryBindingIdSchema.parse(rawBindingId);
    const { requestId, expectedVersion, enabled } =
      RepositoryBindingEnabledRequestSchema.parse(raw);
    const mutation = {
      applicationId,
      bindingId,
      requestId,
      requestSha256: canonicalSha256({
        operation: "set_enabled",
        applicationId,
        bindingId,
        expectedVersion,
        enabled,
      }),
      actorId,
      expectedVersion,
      enabled,
    };
    // Enabling re-checks the connection: a binding must not come back to
    // life on a connection that has since lost its grant. It runs only for a
    // new request id, so a same-content retry still replays. connectionId
    // and repositoryIdentity are immutable, so the binding is read before the
    // mutation transaction; the version predicate still decides races.
    const binding = enabled
      ? await this.store.getBinding(applicationId, bindingId)
      : null;
    const result = await this.store.setBindingEnabled(
      mutation,
      binding
        ? (transaction) =>
            this.requireEligibleConnection(
              transaction,
              applicationId,
              binding.connectionId,
              binding.repositoryIdentity,
            )
        : undefined,
    );
    await this.record(
      enabled
        ? "repository_ci.binding.enabled"
        : "repository_ci.binding.disabled",
      result,
      requestId,
      actorId,
    );
    return result;
  }

  private async requireEligibleConnection(
    transaction: Sql,
    applicationId: string,
    connectionId: string,
    repositoryIdentity: string,
  ): Promise<void> {
    // Application-scoped lookup: another application's connection is absent.
    const connection = await this.connectionsIn(transaction).get(
      applicationId,
      connectionId,
    );
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    const rejection = repositoryBindingConnectionRejection(
      connection,
      applicationId,
      repositoryIdentity,
    );
    if (rejection) throw new IntegrationConnectionStateError(rejection);
  }

  private async record(
    eventType: string,
    { binding, replayed }: RepositoryBindingMutationResult,
    requestId: string,
    actorId: string,
  ): Promise<void> {
    await this.audit({
      eventType,
      message: replayed
        ? "Repository binding mutation replayed"
        : "Repository binding mutation recorded",
      companyId: binding.companyId,
      applicationId: binding.applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        bindingId: binding.id,
        connectionId: binding.connectionId,
        repositoryIdentity: binding.repositoryIdentity,
        version: binding.version,
        enabled: binding.enabled,
        allowedBaseBranchCount: binding.allowedBaseBranches.length,
        allowedWorkflowCount: binding.allowedWorkflows.length,
        requestId,
        replayed,
      },
    });
  }
}
