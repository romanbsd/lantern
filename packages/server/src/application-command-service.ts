import {
  ApplicationBudgetPatchSchema,
  ApplicationControlsPatchSchema,
  ApplicationIdSchema,
  ApplicationLifecycleTransitionRequestSchema,
  CreateApplicationRequestSchema,
  UpdateApplicationConfigurationRequestSchema,
  type ApplicationConfiguration,
  type ApplicationControls,
  type ApplicationLifecycleAction,
  type MoneyMicros,
  type OperatorApplication,
} from "@lantern/contracts";
import type { ApplicationStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { missingApplication } from "./operator-command-helpers.js";

export class ApplicationCommandService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly audit: AuditRecorder,
    private readonly operatorCompanyId: string,
  ) {}

  async createApplication(
    rawInput: Parameters<ApplicationStore["create"]>[0],
    actorId: string,
  ): Promise<OperatorApplication> {
    const input = CreateApplicationRequestSchema.parse(rawInput);
    const application = await this.applications.create(
      input,
      this.operatorCompanyId,
    );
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
}
