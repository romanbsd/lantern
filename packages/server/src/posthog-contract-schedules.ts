import { randomUUID } from "node:crypto";
import { schemaHash } from "@lantern/agent-runtime";
import { CompanySchemaId, companySchemaDocument } from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  ApplicationIdSchema,
  RunScheduleIdSchema,
  PosthogCollectionInputSchema,
  PosthogContractScheduleApplySchema,
  PosthogContractScheduleOptionsSchema,
  PosthogContractSchedulePreviewSchema,
  posthogCollectionCapability,
  posthogEventDefinitionReadScope,
  posthogManagedScheduleCreator,
  posthogProjectReadScope,
  posthogProvider,
  posthogQueryReadScope,
  type PosthogContractScheduleApply,
  type PosthogContractScheduleOptions,
  type PosthogContractSchedulePreview,
  type RunSchedule,
  type RunScheduleInput,
} from "@lantern/contracts";
import { validateScheduleInput } from "@lantern/core";
import {
  ApplicationNotFoundError,
  canonicalSha256,
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  PostgresIntegrationConnectionStore,
  PostgresScheduleStore,
  RunScheduleConflictError,
  type DatabaseClient,
} from "@lantern/db";
import type { AuditRecorder, LanternLogger } from "@lantern/observability";
import type { Sql } from "postgres";

type PlanAction = {
  action: PosthogContractSchedulePreview["changes"][number]["action"];
  event: string | null;
  funnelKey: string | null;
  definition: RunScheduleInput | null;
  current: RunSchedule | null;
};

type Plan = {
  preview: PosthogContractSchedulePreview;
  actions: readonly PlanAction[];
  companyId: string;
};

/** Deterministic daily schedules for declared events and funnels, without credentials. */
export function buildPosthogContractSchedules(options: {
  events: readonly string[];
  funnels?: readonly { key: string; steps: readonly string[] }[] | undefined;
  collection: PosthogContractScheduleOptions;
  schemaRef: string;
  schemaHash: string;
}): readonly {
  event: string;
  funnelKey: string | null;
  schedule: RunScheduleInput;
}[] {
  const collection = PosthogContractScheduleOptionsSchema.parse(
    options.collection,
  );
  const eventSchedules = options.events.map((event) => {
    const hash = canonicalSha256(event);
    const minuteSlot = Number.parseInt(hash.slice(0, 8), 16) % 120;
    const shortName = Array.from(event).slice(0, 70).join("");
    const key = `posthog_contract_${hash.slice(0, 24)}`;
    const input = {
      connectionId: collection.connectionId,
      event,
      stream: key,
      metric: key,
      lookbackDays: collection.lookbackDays,
      freshnessHours: collection.freshnessHours,
      consentCaveat: collection.consentCaveat,
      coverageCaveat: collection.coverageCaveat,
    };
    PosthogCollectionInputSchema.parse(input);
    return {
      event,
      funnelKey: null,
      schedule: {
        name: `PostHog ${shortName} [${hash.slice(0, 16)}]`,
        cronExpression: `${String(minuteSlot % 60)} ${String(2 + Math.floor(minuteSlot / 60))} * * *`,
        timezone: "UTC",
        jitterSeconds: 0,
        misfirePolicy: "latest" as const,
        misfireGraceSeconds: 14_400,
        maxCatchUpRuns: 1,
        enabled: true,
        template: {
          role: "growth-analyst",
          capability: posthogCollectionCapability,
          recipient: "worker",
          input,
          schemaRef: options.schemaRef,
          schemaHash: options.schemaHash,
        },
      },
    };
  });
  const funnelSchedules = (options.funnels ?? []).map((funnel) => {
    const hash = canonicalSha256(funnel.key);
    const minuteSlot = Number.parseInt(hash.slice(0, 8), 16) % 120;
    const key = `posthog_funnel_${hash.slice(0, 24)}`;
    const event = funnel.steps[0];
    if (event === undefined)
      throw new Error("PostHog funnel must contain at least two steps");
    const input = {
      connectionId: collection.connectionId,
      event,
      funnelSteps: funnel.steps.slice(1),
      funnelKey: funnel.key,
      stream: key,
      metric: key,
      lookbackDays: collection.lookbackDays,
      freshnessHours: collection.freshnessHours,
      consentCaveat: collection.consentCaveat,
      coverageCaveat: collection.coverageCaveat,
    };
    PosthogCollectionInputSchema.parse(input);
    return {
      event,
      funnelKey: funnel.key,
      schedule: {
        name: `PostHog funnel ${funnel.key} [${hash.slice(0, 16)}]`,
        cronExpression: `${String(minuteSlot % 60)} ${String(4 + Math.floor(minuteSlot / 60))} * * *`,
        timezone: "UTC",
        jitterSeconds: 0,
        misfirePolicy: "latest" as const,
        misfireGraceSeconds: 14_400,
        maxCatchUpRuns: 1,
        enabled: true,
        template: {
          role: "growth-analyst",
          capability: posthogCollectionCapability,
          recipient: "worker" as const,
          input,
          schemaRef: options.schemaRef,
          schemaHash: options.schemaHash,
        },
      },
    };
  });
  return [...eventSchedules, ...funnelSchedules];
}

/** Explicit operator activation and reconciliation of Lantern-owned schedules. */
export class PosthogContractScheduleService {
  constructor(
    private readonly sql: DatabaseClient["sql"],
    private readonly audit: AuditRecorder,
    private readonly logger: LanternLogger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async preview(
    rawApplicationId: string,
    rawOptions: PosthogContractScheduleOptions,
  ): Promise<PosthogContractSchedulePreview> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const options = PosthogContractScheduleOptionsSchema.parse(rawOptions);
    return (await this.plan(this.sql, applicationId, options)).preview;
  }

  async apply(
    rawApplicationId: string,
    rawInput: PosthogContractScheduleApply,
    actorId: string,
  ): Promise<{
    preview: PosthogContractSchedulePreview;
    scheduleIds: string[];
  }> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = PosthogContractScheduleApplySchema.parse(rawInput);
    const { requestId, expectedPlanSha256, ...options } = input;
    const result = await this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`posthog-contract-schedules:${applicationId}`}, 0)
        )
      `;
      const plan = await this.plan(transaction, applicationId, options, true);
      if (plan.preview.planSha256 !== expectedPlanSha256)
        throw new RunScheduleConflictError(
          "PostHog event contract or collection settings changed; preview again",
        );
      const store = new PostgresScheduleStore(transaction);
      const scheduleIds: string[] = [];
      const now = this.now();
      for (const item of plan.actions) {
        if (item.action === "unchanged") {
          if (item.current) scheduleIds.push(item.current.id);
          continue;
        }
        if (item.action === "disable") {
          if (!item.current) throw new Error("Missing stale managed schedule");
          const disabled = await store.update(
            {
              ...item.current,
              enabled: false,
              version: item.current.version + 1,
              updatedAt: now.toISOString(),
            },
            item.current.version,
          );
          scheduleIds.push(disabled.id);
          continue;
        }
        if (!item.definition)
          throw new Error("Missing PostHog schedule definition");
        if (item.action === "update") {
          if (!item.current) throw new Error("Missing managed schedule");
          const next = validateScheduleInput(
            item.definition,
            item.current.id,
            now,
          );
          const updated = await store.update(
            {
              ...item.current,
              ...item.definition,
              version: item.current.version + 1,
              nextScheduledAt: next.scheduledAt,
              nextRunAt: next.dueAt,
              updatedAt: now.toISOString(),
            },
            item.current.version,
          );
          scheduleIds.push(updated.id);
          continue;
        }
        const id = RunScheduleIdSchema.parse(randomUUID());
        const next = validateScheduleInput(item.definition, id, now);
        const created = await store.create({
          ...item.definition,
          id,
          companyId: plan.companyId,
          applicationId,
          version: 1,
          nextScheduledAt: next.scheduledAt,
          nextRunAt: next.dueAt,
          lastScheduledAt: null,
          lastRunId: null,
          skippedOccurrences: 0,
          createdBy: posthogManagedScheduleCreator,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        });
        scheduleIds.push(created.id);
      }
      return { preview: plan.preview, scheduleIds, companyId: plan.companyId };
    });
    const counts = result.preview.changes.reduce<Record<string, number>>(
      (acc, change) => {
        acc[change.action] = (acc[change.action] ?? 0) + 1;
        return acc;
      },
      {},
    );
    await this.audit({
      eventType: "posthog.contract_schedules.reconciled",
      message: "PostHog contract collection schedules reconciled",
      companyId: result.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId,
        contractSha256: result.preview.eventSchemaSha256,
        planSha256: result.preview.planSha256,
        counts,
        scheduleIds: result.scheduleIds,
      },
    });
    this.logger.info(
      {
        eventType: "posthog.contract_schedules.reconciled",
        applicationId,
        requestId,
        counts,
      },
      "PostHog contract collection schedules reconciled",
    );
    return { preview: result.preview, scheduleIds: result.scheduleIds };
  }

  private async plan(
    sql: Sql,
    applicationId: string,
    options: PosthogContractScheduleOptions,
    lock = false,
  ): Promise<Plan> {
    const rows = await sql<
      Array<{ company_id: string; configuration: unknown }>
    >`
      SELECT app.company_id::text, config.configuration
      FROM applications app
      JOIN application_configurations config ON config.application_id = app.id
      WHERE app.id = ${applicationId}
      ${lock ? sql`FOR SHARE OF app, config` : sql``}
    `;
    const application = rows[0];
    if (!application)
      throw new ApplicationNotFoundError("Application not found");
    const configuration = ApplicationConfigurationSchema.parse(
      application.configuration,
    );
    const eventSchema = configuration.analytics.posthogEventSchema;
    if (!eventSchema)
      throw new IntegrationConnectionStateError(
        "Application has no PostHog event contract",
      );
    if (lock)
      await sql`
        SELECT id FROM integration_connections
        WHERE application_id = ${applicationId} AND id = ${options.connectionId}
        FOR SHARE
      `;
    const connection = await new PostgresIntegrationConnectionStore(sql).get(
      applicationId,
      options.connectionId,
    );
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "PostHog connection not found",
      );
    if (
      connection.applicationId !== applicationId ||
      connection.scope !== "application" ||
      connection.provider !== posthogProvider ||
      !connection.enabled ||
      !connection.secretRef ||
      !/^[1-9][0-9]*$/.test(connection.accountIdentity) ||
      !connection.capabilities.includes(posthogCollectionCapability) ||
      !connection.grantedScopes.includes(posthogQueryReadScope) ||
      !connection.grantedScopes.includes(posthogProjectReadScope) ||
      !connection.grantedScopes.includes(posthogEventDefinitionReadScope)
    )
      throw new IntegrationConnectionStateError(
        "An enabled, application-scoped PostHog connection with collection and read scopes is required",
      );
    const definitions = buildPosthogContractSchedules({
      events: eventSchema.events,
      funnels: eventSchema.funnels,
      collection: options,
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
    });
    const schedules = await new PostgresScheduleStore(sql).list(applicationId);
    const byName = new Map(
      schedules.map((schedule) => [schedule.name, schedule]),
    );
    const desiredNames = new Set(definitions.map((item) => item.schedule.name));
    const actions: PlanAction[] = definitions.map(
      ({ event, funnelKey, schedule }) => {
        const current = byName.get(schedule.name) ?? null;
        if (current && current.createdBy !== posthogManagedScheduleCreator)
          throw new RunScheduleConflictError(
            "A non-managed schedule occupies a PostHog contract schedule name",
          );
        return {
          action: !current
            ? "create"
            : sameDefinition(current, schedule)
              ? "unchanged"
              : "update",
          event,
          funnelKey,
          definition: schedule,
          current,
        };
      },
    );
    for (const schedule of schedules) {
      if (schedule.createdBy !== posthogManagedScheduleCreator) continue;
      if (schedule.template.capability !== posthogCollectionCapability)
        throw new RunScheduleConflictError(
          "Managed PostHog schedule capability was changed",
        );
      if (desiredNames.has(schedule.name)) continue;
      if (schedule.enabled)
        actions.push({
          action: "disable",
          event: null,
          funnelKey: null,
          definition: null,
          current: schedule,
        });
    }
    const eventSchemaSha256 = canonicalSha256(eventSchema);
    const preview = PosthogContractSchedulePreviewSchema.parse({
      applicationId,
      eventSchemaVersion: eventSchema.version,
      eventSchemaSha256,
      planSha256: canonicalSha256({
        applicationId,
        eventSchemaSha256,
        definitions,
      }),
      changes: actions.map((action) => ({
        event: action.event,
        funnelKey: action.funnelKey,
        name: action.definition?.name ?? action.current?.name,
        action: action.action,
        cronExpression:
          action.definition?.cronExpression ?? action.current?.cronExpression,
        scheduleId: action.current?.id ?? null,
      })),
    });
    return { preview, actions, companyId: application.company_id };
  }
}

function sameDefinition(
  current: RunSchedule,
  desired: RunScheduleInput,
): boolean {
  return (
    current.name === desired.name &&
    current.cronExpression === desired.cronExpression &&
    current.timezone === desired.timezone &&
    current.jitterSeconds === desired.jitterSeconds &&
    current.misfirePolicy === desired.misfirePolicy &&
    current.misfireGraceSeconds === desired.misfireGraceSeconds &&
    current.maxCatchUpRuns === desired.maxCatchUpRuns &&
    current.enabled === desired.enabled &&
    canonicalSha256(current.template) === canonicalSha256(desired.template)
  );
}
