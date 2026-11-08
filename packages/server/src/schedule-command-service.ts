import {
  CompanySchemaId,
  companySchemaDocument,
  type IntegrationConnection,
  type Run,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  RunScheduleIdSchema,
  type OperatorApplication,
  type AppMarketScanPlanInput,
  AppMarketScanPlanInputSchema,
  GrowthMissionInputSchema,
  growthMissionCapability,
  marketScoutingCapability,
  MarketScoutingRunInputSchema,
  appMarketAccountIdentity,
  appMarketAdapterRevision,
  appMarketCollectionCapability,
  appMarketProvider,
  appMarketReadScope,
  RunScheduleInputSchema,
  RunSchedulePatchSchema,
  type RunSchedule,
  type RunScheduleInput,
  type RunSchedulePatch,
  type ScheduleRunNowInput,
} from "@lantern/contracts";
import {
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  type ApplicationStore,
  type IntegrationConnectionStore,
  RunScheduleNotFoundError,
  RunScheduleStateError,
  type RunScheduleStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { createHash, randomUUID } from "node:crypto";
import { schemaHash } from "@lantern/agent-runtime";
import { validateScheduleInput } from "@lantern/core";
import {
  assertKnownCapability,
  assertSameAppMarketSchedule,
  isUniqueViolation,
  missingApplication,
} from "./operator-command-helpers.js";
import type { RunControl } from "./routes/runs.js";
import { buildAppMarketScanSchedules } from "./app-market-scan-plan.js";

function validateMissionSchedule(input: RunScheduleInput): void {
  if (input.template.capability === marketScoutingCapability) {
    MarketScoutingRunInputSchema.parse(input.template.input);
    if (
      input.name !== "Continuous market scouting" ||
      input.template.role !== "growth-scout" ||
      input.template.recipient !== "worker"
    ) {
      throw new RunScheduleStateError(
        "Market scouting must use its canonical name, role and worker recipient",
      );
    }
    return;
  }
  if (input.template.capability !== growthMissionCapability) return;
  GrowthMissionInputSchema.parse(input.template.input);
  if (
    input.name !== "Autonomous growth mission" ||
    input.template.role !== "growth-mission" ||
    input.template.recipient !== "worker"
  ) {
    throw new RunScheduleStateError(
      "Growth mission must use its canonical name, role and worker recipient",
    );
  }
}

export class ScheduleCommandService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly audit: AuditRecorder,
    private readonly schedules?: RunScheduleStore,
    private readonly integrationConnections?: IntegrationConnectionStore,
    private readonly runControl?: RunControl,
  ) {}
  private scheduleStore(): RunScheduleStore {
    if (!this.schedules) throw new Error("Run schedules are unavailable");
    return this.schedules;
  }
  private integrationStore(): IntegrationConnectionStore {
    if (!this.integrationConnections)
      throw new Error("Integration connections are unavailable");
    return this.integrationConnections;
  }

  private async requireApplication(
    applicationId: string,
  ): Promise<OperatorApplication> {
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    return application;
  }
  async applicationCompanyId(applicationId: string): Promise<string> {
    await this.requireApplication(applicationId);
    const companyId =
      await this.scheduleStore().applicationCompanyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    return companyId;
  }

  async installGrowthMission(
    applicationId: string,
    requestId: string,
    actorId: string,
  ): Promise<RunSchedule> {
    const application = await this.requireApplication(
      ApplicationIdSchema.parse(applicationId),
    );
    const input = GrowthMissionInputSchema.parse({
      missionId: requestId,
      startedAt: new Date().toISOString(),
      intervalDays: 7,
      objective: `Improve sustainable Google Play acquisition for ${application.name} through verified product positioning, public review evidence and measured outcomes. Prioritize one small low-risk listing improvement; explicitly identify missing access and measurement.`,
    });
    const existing = (await this.scheduleStore().list(applicationId)).find(
      (s) => s.template.capability === growthMissionCapability,
    );
    if (existing) return existing;
    try {
      return await this.createSchedule(
        applicationId,
        {
          name: "Autonomous growth mission",
          cronExpression: "*/5 * * * *",
          timezone: application.timezone,
          jitterSeconds: 0,
          misfirePolicy: "latest",
          misfireGraceSeconds: 3_600,
          maxCatchUpRuns: 1,
          // The durable scouting activation intent enables this schedule only
          // after policy and request receipts have committed.
          enabled: false,
          template: {
            role: "growth-mission",
            capability: growthMissionCapability,
            recipient: "worker",
            input,
            schemaRef: CompanySchemaId,
            schemaHash: schemaHash(companySchemaDocument()),
          },
        },
        actorId,
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = (await this.scheduleStore().list(applicationId)).find(
        (s) => s.template.capability === growthMissionCapability,
      );
      if (!raced) throw error;
      return raced;
    }
  }

  async installMarketScoutingSchedule(
    applicationId: string,
    actorId: string,
  ): Promise<RunSchedule> {
    await this.requireApplication(ApplicationIdSchema.parse(applicationId));
    const existing = (await this.scheduleStore().list(applicationId)).find(
      (schedule) => schedule.template.capability === marketScoutingCapability,
    );
    if (existing) return existing;
    try {
      return await this.createSchedule(
        applicationId,
        {
          name: "Continuous market scouting",
          // Poll hourly; the durable policy's cadence is enforced by the
          // runtime's nextDueAt gate and may be configured from 1 to 24 hours.
          cronExpression: "0 * * * *",
          timezone: "UTC",
          jitterSeconds: 0,
          misfirePolicy: "latest",
          misfireGraceSeconds: 21_600,
          maxCatchUpRuns: 1,
          // The durable scouting activation intent enables this schedule only
          // after policy and request receipts have committed.
          enabled: false,
          template: {
            role: "growth-scout",
            capability: marketScoutingCapability,
            recipient: "worker",
            input: MarketScoutingRunInputSchema.parse({ schemaVersion: 1 }),
            schemaRef: CompanySchemaId,
            schemaHash: schemaHash(companySchemaDocument()),
          },
        },
        actorId,
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = (await this.scheduleStore().list(applicationId)).find(
        (schedule) => schedule.template.capability === marketScoutingCapability,
      );
      if (!raced) throw error;
      return raced;
    }
  }
  async createSchedule(
    applicationId: string,
    rawInput: RunScheduleInput,
    actorId: string,
  ): Promise<RunSchedule> {
    const scopedApplicationId = ApplicationIdSchema.parse(applicationId);
    await this.requireApplication(scopedApplicationId);
    const companyId =
      await this.scheduleStore().applicationCompanyId(scopedApplicationId);
    if (!companyId) throw missingApplication(scopedApplicationId);
    const input = RunScheduleInputSchema.parse(rawInput);
    assertKnownCapability(input.template.capability);
    validateMissionSchedule(input);
    const id = RunScheduleIdSchema.parse(randomUUID());
    const now = new Date();
    const next = validateScheduleInput(input, id, now);
    const schedule = await this.scheduleStore().create({
      ...input,
      id,
      companyId,
      applicationId: scopedApplicationId,
      version: 1,
      nextScheduledAt: next.scheduledAt,
      nextRunAt: next.dueAt,
      lastScheduledAt: null,
      lastRunId: null,
      skippedOccurrences: 0,
      createdBy: actorId,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    await this.audit({
      eventType: "schedule.created",
      message: `Run schedule ${schedule.name} was created`,
      companyId: schedule.companyId,
      applicationId: scopedApplicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        scheduleId: schedule.id,
        capability: schedule.template.capability,
      },
    });
    return schedule;
  }
  async installOpportunityReviewCadence(
    applicationId: string,
    requestId: string,
    actorId: string,
  ): Promise<RunSchedule> {
    const application = await this.requireApplication(applicationId);
    const existing = (await this.scheduleStore().list(applicationId)).find(
      (schedule) =>
        schedule.template.capability === "marketing.opportunity_review",
    );
    if (existing) return existing;

    let schedule: RunSchedule;
    try {
      schedule = await this.createSchedule(
        applicationId,
        {
          name: "Weekly opportunity review",
          cronExpression: "0 9 * * 1",
          timezone: application.timezone,
          jitterSeconds: 900,
          misfirePolicy: "latest",
          misfireGraceSeconds: 14_400,
          maxCatchUpRuns: 1,
          enabled: true,
          template: {
            role: "marketing-director",
            capability: "marketing.opportunity_review",
            recipient: "worker",
            input: {
              objective:
                "Review current opportunities and propose evidence-backed weekly accept, reject, defer, stop, continue, and scale priorities.",
              memoryPolicy:
                "Use recalled application memory only as advisory context; authoritative current evidence wins conflicts.",
            },
            schemaRef: CompanySchemaId,
            schemaHash: schemaHash(companySchemaDocument()),
          },
        },
        actorId,
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const concurrentlyCreated = (
        await this.scheduleStore().list(applicationId)
      ).find(
        (candidate) =>
          candidate.name === "Weekly opportunity review" &&
          candidate.template.capability === "marketing.opportunity_review",
      );
      if (!concurrentlyCreated) throw error;
      return concurrentlyCreated;
    }
    await this.audit({
      eventType: "opportunity_review_cadence.installed",
      message: "Weekly opportunity review cadence installed",
      companyId: schedule.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { requestId, scheduleId: schedule.id },
    });
    return schedule;
  }
  async installAppMarketScanPlan(
    rawApplicationId: string,
    rawInput: AppMarketScanPlanInput,
    actorId: string,
  ): Promise<readonly RunSchedule[]> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const application = await this.requireApplication(applicationId);
    const input = AppMarketScanPlanInputSchema.parse(rawInput);
    const connection = await this.requireAuthorizedAppMarketConnection(
      applicationId,
      input.connectionId,
    );
    const definitions = buildAppMarketScanSchedules({
      input,
      timezone: application.timezone,
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
    });
    const installed: RunSchedule[] = [];
    const existingSchedules = await this.scheduleStore().list(applicationId);

    for (const definition of definitions) {
      const existing = existingSchedules.find(
        (schedule) => schedule.name === definition.name,
      );
      if (existing) assertSameAppMarketSchedule(existing, definition);
    }

    for (const definition of definitions) {
      const existing = existingSchedules.find(
        (schedule) => schedule.name === definition.name,
      );
      if (existing) {
        installed.push(existing);
        continue;
      }
      try {
        installed.push(
          await this.createSchedule(applicationId, definition, actorId),
        );
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const concurrentlyCreated = (
          await this.scheduleStore().list(applicationId)
        ).find((schedule) => schedule.name === definition.name);
        if (!concurrentlyCreated) throw error;
        assertSameAppMarketSchedule(concurrentlyCreated, definition);
        installed.push(concurrentlyCreated);
      }
    }

    await this.audit({
      eventType: "aso.app_market.scan_plan.installed",
      message: "App-market recurring scan plan installed",
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: input.requestId,
        connectionId: input.connectionId,
        scheduleIds: installed.map((schedule) => schedule.id),
      },
    });
    return installed;
  }
  async updateSchedule(
    applicationId: string,
    scheduleId: string,
    rawPatch: RunSchedulePatch,
    expectedVersion: number,
    actorId: string,
  ): Promise<RunSchedule> {
    await this.requireApplication(applicationId);
    const current = await this.scheduleStore().get(applicationId, scheduleId);
    if (!current) throw new RunScheduleNotFoundError("Run schedule not found");
    const patch = RunSchedulePatchSchema.parse(rawPatch);
    if (
      current.template.capability === growthMissionCapability &&
      patch.template
    ) {
      throw new RunScheduleStateError(
        "Mission identity and task input are immutable; pause the mission instead",
      );
    }
    const input = RunScheduleInputSchema.parse({
      name: patch.name ?? current.name,
      cronExpression: patch.cronExpression ?? current.cronExpression,
      timezone: patch.timezone ?? current.timezone,
      jitterSeconds: patch.jitterSeconds ?? current.jitterSeconds,
      misfirePolicy: patch.misfirePolicy ?? current.misfirePolicy,
      misfireGraceSeconds:
        patch.misfireGraceSeconds ?? current.misfireGraceSeconds,
      maxCatchUpRuns: patch.maxCatchUpRuns ?? current.maxCatchUpRuns,
      enabled: patch.enabled ?? current.enabled,
      template: patch.template ?? current.template,
    });
    assertKnownCapability(input.template.capability);
    validateMissionSchedule(input);
    const now = new Date();
    const next = validateScheduleInput(input, current.id, now);
    const updated = await this.scheduleStore().update(
      {
        ...current,
        ...input,
        nextScheduledAt: next.scheduledAt,
        nextRunAt: next.dueAt,
        updatedAt: now.toISOString(),
      },
      expectedVersion,
    );
    await this.audit({
      eventType: "schedule.updated",
      message: `Run schedule ${updated.name} was updated`,
      companyId: updated.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        scheduleId,
        enabled: updated.enabled,
        changedFields: Object.keys(patch).sort(),
      },
    });
    return updated;
  }
  async setMarketScoutingScheduleEnabled(
    applicationId: string,
    scheduleId: string,
    enabled: boolean,
    actorId: string,
  ): Promise<RunSchedule> {
    const current = await this.scheduleStore().get(applicationId, scheduleId);
    if (
      current?.name !== "Continuous market scouting" ||
      current.template.capability !== marketScoutingCapability
    ) {
      throw new RunScheduleStateError(
        "Only the owned market scouting schedule can be changed",
      );
    }
    if (current.enabled === enabled) return current;
    return this.updateSchedule(
      applicationId,
      scheduleId,
      { enabled },
      current.version,
      actorId,
    );
  }
  async getOwnedMarketScoutingSchedule(
    applicationId: string,
    scheduleId: string,
  ): Promise<RunSchedule | null> {
    const current = await this.scheduleStore().get(applicationId, scheduleId);
    if (
      current?.name !== "Continuous market scouting" ||
      current.template.capability !== marketScoutingCapability
    )
      return null;
    return current;
  }
  async runScheduleNow(
    applicationId: string,
    scheduleId: string,
    input: ScheduleRunNowInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl) throw new Error("Scheduled runs are unavailable");
    const application = await this.requireApplication(applicationId);
    if (application.status !== "active") {
      throw new RunScheduleStateError(
        "Only active applications can run schedules",
      );
    }
    const schedule = await this.scheduleStore().get(applicationId, scheduleId);
    if (!schedule) throw new RunScheduleNotFoundError("Run schedule not found");
    if (!schedule.enabled)
      throw new RunScheduleStateError("Paused schedules cannot run");
    assertKnownCapability(schedule.template.capability);
    const requestHash = createHash("sha256")
      .update(input.requestId)
      .digest("hex");
    const run = await this.runControl.create({
      companyId: schedule.companyId,
      applicationId,
      ...schedule.template,
      idempotencyKey: `schedule:${schedule.id}:manual:${requestHash}`,
      requestedBy: { kind: "human", id: actorId },
      parentRunId: null,
      deadline: null,
    });
    await this.scheduleStore().recordManualRun(
      applicationId,
      scheduleId,
      run.id,
    );
    await this.audit({
      eventType: "schedule.run_now",
      message: `Run schedule ${schedule.name} was queued manually`,
      companyId: schedule.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: { scheduleId },
    });
    return run;
  }
  private async requireAuthorizedAppMarketConnection(
    applicationId: string,
    connectionId: string,
  ): Promise<IntegrationConnection> {
    const connection = await this.integrationStore().get(
      applicationId,
      connectionId,
    );
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }
    if (
      connection.provider !== appMarketProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      connection.secretRef !== null ||
      connection.accountIdentity !== appMarketAccountIdentity ||
      connection.manifestRevision !== appMarketAdapterRevision ||
      !connection.capabilities.includes(appMarketCollectionCapability) ||
      !connection.grantedScopes.includes(appMarketReadScope)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot collect application-scoped public app-market evidence",
      );
    }
    return connection;
  }
}
