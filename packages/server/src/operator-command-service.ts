import type { ExternalAction } from "@lantern/company-model";
import {
  ApprovalResolutionSchema,
  ApplicationBudgetPatchSchema,
  ApplicationControlsPatchSchema,
  ApplicationIdSchema,
  ApplicationLifecycleTransitionRequestSchema,
  CreateApplicationRequestSchema,
  PayloadOperatorCommandSchema,
  UpdateApplicationConfigurationRequestSchema,
  type ApplicationConfiguration,
  type ApplicationControls,
  type ApplicationLifecycleAction,
  type MoneyMicros,
  type OperatorApplication,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import {
  ApplicationNotFoundError,
  type ExternalActionApproval,
  type ApplicationStore,
  type AssetApprovalStore,
} from "@lantern/db";
import type { Approval } from "@lantern/contracts";
import type { AuditRecorder } from "@lantern/observability";

export interface ExternalActionCommandStore {
  list(applicationId: string): Promise<readonly ExternalAction[]>;
  pendingApprovals(
    applicationId: string,
  ): Promise<readonly ExternalActionApproval[]>;
  resolve(
    applicationId: string,
    actionId: string,
    status: "approved" | "rejected",
    actorId: string,
    reason: string | null,
  ): Promise<ExternalAction>;
}

export interface MemoryProjectionCommands {
  status(applicationId: string): Promise<unknown>;
  retry(applicationId: string): Promise<unknown>;
  rebuild(applicationId: string): Promise<unknown>;
}

export class OperatorCommandService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly assetApprovals: AssetApprovalStore,
    private readonly externalActions: ExternalActionCommandStore,
    private readonly audit: AuditRecorder,
    private readonly memoryProjections?: MemoryProjectionCommands,
  ) {}

  async execute(
    rawCommand: PayloadOperatorCommand,
    actorId: string,
  ): Promise<unknown> {
    const command = PayloadOperatorCommandSchema.parse(rawCommand);
    switch (command.type) {
      case "application.create":
        return this.createApplication(command.input, actorId);
      case "application.budget_limit.update":
        return this.updateBudgetLimit(
          command.applicationId,
          command.input,
          actorId,
        );
      case "application.configuration.update":
        return this.updateConfiguration(
          command.applicationId,
          command.input.configuration,
          actorId,
        );
      case "application.controls.update":
        return this.updateControls(
          command.applicationId,
          command.input,
          actorId,
        );
      case "application.lifecycle.transition":
        return this.transitionApplicationLifecycle(
          command.applicationId,
          command.input.action,
          actorId,
        );
      case "approval.resolve":
        return this.resolveAssetApproval(
          command.applicationId,
          command.approvalId,
          command.input,
          actorId,
        );
      case "external_action.resolve":
        return this.resolveExternalAction(
          command.applicationId,
          command.actionId,
          command.input,
          actorId,
        );
      case "memory.projection.status":
        return this.memoryCommand("status", command.applicationId, actorId);
      case "memory.projection.retry":
        return this.memoryCommand("retry", command.applicationId, actorId);
      case "memory.projection.rebuild":
        return this.memoryCommand("rebuild", command.applicationId, actorId);
    }
  }

  private async memoryCommand(
    operation: "status" | "retry" | "rebuild",
    applicationId: string,
    actorId: string,
  ): Promise<unknown> {
    if (!this.memoryProjections)
      throw new Error("Memory projection operations are unavailable");
    const result = await this.memoryProjections[operation](applicationId);
    await this.audit({
      eventType: `memory.projection.${operation}`,
      message: `Memory projection ${operation} completed`,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { result },
    });
    return result;
  }

  async createApplication(
    rawInput: Parameters<ApplicationStore["create"]>[0],
    actorId: string,
  ): Promise<OperatorApplication> {
    const input = CreateApplicationRequestSchema.parse(rawInput);
    const application = await this.applications.create(input);
    await this.audit({
      eventType: "application.created",
      message: `Application ${application.slug} was created`,
      applicationId: application.id,
      actor: { kind: "human", id: actorId },
      metadata: { slug: application.slug, name: application.name },
    });
    return application;
  }

  async updateConfiguration(
    rawApplicationId: string,
    rawConfiguration: ApplicationConfiguration,
    actorId: string,
  ): Promise<ApplicationConfiguration> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const { configuration } = UpdateApplicationConfigurationRequestSchema.parse(
      { configuration: rawConfiguration },
    );
    const updated = await this.applications.updateConfiguration(
      applicationId,
      configuration,
    );
    if (!updated) throw missingApplication(applicationId);
    await this.audit({
      eventType: "application.configuration.updated",
      message: "Application configuration was updated",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { configuredKeys: Object.keys(configuration).sort() },
    });
    return updated;
  }

  async updateControls(
    rawApplicationId: string,
    rawPatch: Parameters<ApplicationStore["updateControls"]>[1],
    actorId: string,
  ): Promise<ApplicationControls> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const patch = ApplicationControlsPatchSchema.parse(rawPatch);
    const updated = await this.applications.updateControls(
      applicationId,
      patch,
      actorId,
    );
    if (!updated) throw missingApplication(applicationId);
    await this.audit({
      eventType: "application.controls.updated",
      message: "Application execution controls were updated",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { patch },
    });
    return updated;
  }

  async updateBudgetLimit(
    rawApplicationId: string,
    rawInput: { monthlyLimitMicros: MoneyMicros },
    actorId: string,
  ): Promise<MoneyMicros> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const { monthlyLimitMicros } = ApplicationBudgetPatchSchema.parse(rawInput);
    const updated = await this.applications.updateBudgetLimit(
      applicationId,
      monthlyLimitMicros,
    );
    if (!updated) throw missingApplication(applicationId);
    await this.audit({
      eventType: "application.budget_limit.updated",
      message: "Application monthly spending ceiling was updated",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { monthlyLimitMicros: updated },
    });
    return updated;
  }

  async transitionApplicationLifecycle(
    rawApplicationId: string,
    rawAction: ApplicationLifecycleAction,
    actorId: string,
  ): Promise<OperatorApplication> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const { action } = ApplicationLifecycleTransitionRequestSchema.parse({
      action: rawAction,
    });
    const application = await this.applications.transitionLifecycle(
      applicationId,
      action,
    );
    if (!application) throw missingApplication(applicationId);
    await this.audit({
      eventType: `application.lifecycle.${action}`,
      message: `Application lifecycle action ${action} completed`,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { action, status: application.status },
    });
    return application;
  }

  async resolveAssetApproval(
    rawApplicationId: string,
    approvalId: string,
    rawResolution: {
      status: "approved" | "rejected";
      reason?: string | null | undefined;
    },
    actorId: string,
  ): Promise<Approval> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const resolution = ApprovalResolutionSchema.parse(rawResolution);
    const resolved = await this.assetApprovals.resolve(
      applicationId,
      approvalId,
      resolution.status,
      actorId,
      resolution.reason ?? null,
    );
    await this.audit({
      eventType: `approval.${resolution.status}`,
      message: `Approval was ${resolution.status}`,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        approvalId,
        assetId: resolved.assetId,
        reason: resolution.reason ?? null,
      },
    });
    return resolved;
  }

  async resolveExternalAction(
    rawApplicationId: string,
    actionId: string,
    rawResolution: {
      status: "approved" | "rejected";
      reason?: string | null | undefined;
    },
    actorId: string,
  ): Promise<ExternalAction> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const resolution = ApprovalResolutionSchema.parse(rawResolution);
    const action = await this.externalActions.resolve(
      applicationId,
      actionId,
      resolution.status,
      actorId,
      resolution.reason ?? null,
    );
    await this.audit({
      eventType: `external_action.${resolution.status}`,
      message: `External action ${resolution.status}`,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId,
        requestSha256: action.requestSha256,
        reason: resolution.reason ?? null,
      },
    });
    return action;
  }
}

function missingApplication(applicationId: string): ApplicationNotFoundError {
  return new ApplicationNotFoundError(`Application ${applicationId} not found`);
}
