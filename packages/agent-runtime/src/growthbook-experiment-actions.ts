import { randomUUID } from "node:crypto";
import {
  growthBookExperimentActionCapability,
  growthBookExperimentsReadCapability,
  growthBookExperimentsWriteCapability,
  growthBookFeaturesReadCapability,
  growthBookFeaturesRollbackCapability,
  growthBookFeaturesWriteCapability,
  growthBookProvider,
  GrowthBookExperimentActionRequestSchema,
  type GrowthBookFeatureExperimentSnapshot,
} from "@lantern/contracts";
import { assignmentDigest, canonicalSha256 } from "@lantern/core";
import {
  GrowthBookExperimentActionError,
  GrowthBookExperimentActions,
  parseGrowthBookWriteCredential,
  providerResponseDigest,
  readGrowthBookSnapshot,
} from "@lantern/adapters";
import type { Evidence } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import { resolveSecret } from "@lantern/config";
import type { DatabaseClient } from "@lantern/db";
import {
  PostgresEvidenceStore,
  PostgresGrowthBookExperimentStore,
  PostgresIntegrationConnectionStore,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapter,
  type ExternalActionAdapterRegistry,
} from "./external-action-runtime.js";

export function registerGrowthBookExperimentActionAdapter(
  registry: ExternalActionAdapterRegistry,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  options: { allowedHosts: readonly string[]; timeoutMs: number },
  logger: LanternLogger,
): void {
  registry.register(
    growthBookExperimentActionCapability,
    createGrowthBookExperimentActionAdapter({
      allowedHosts: options.allowedHosts,
      evidence: new PostgresEvidenceStore(database.sql),
      loadApplication: async (applicationId) => {
        const rows = await database.sql<
          Array<{ status: string; external_actions_enabled: boolean }>
        >`
          SELECT app.status, controls.external_actions_enabled
            FROM applications app
            JOIN application_controls controls ON controls.application_id = app.id
           WHERE app.id = ${applicationId}
           LIMIT 1
        `;
        const row = rows[0];
        return row
          ? {
              externalActionsEnabled: row.external_actions_enabled,
              status: row.status,
            }
          : null;
      },
      loadSecret: (reference) =>
        resolveSecret(environment, {
          maxBytes: 8_192,
          name: reference,
        }).reveal(),
      logger,
      results: new PostgresGrowthBookExperimentStore(database.sql),
      timeoutMs: options.timeoutMs,
      connections: new PostgresIntegrationConnectionStore(database.sql),
    }),
    { policyAdmission: "approval_only" },
  );
}

export function createGrowthBookExperimentActionAdapter(dependencies: {
  connections: Pick<PostgresIntegrationConnectionStore, "get">;
  evidence: Pick<PostgresEvidenceStore, "record">;
  results: Pick<
    PostgresGrowthBookExperimentStore,
    "insertResult" | "recordCreateStep" | "insertBinding"
  >;
  loadApplication: (
    applicationId: string,
  ) => Promise<{ status: string; externalActionsEnabled: boolean } | null>;
  loadSecret: (secretRef: string) => string;
  allowedHosts: readonly string[];
  timeoutMs: number;
  logger?: LanternLogger;
  fetchImplementation?: typeof fetch;
  readSnapshot?: (
    client: GrowthBookExperimentActions,
    request: ReturnType<typeof GrowthBookExperimentActionRequestSchema.parse>,
    signal: AbortSignal,
  ) => Promise<GrowthBookFeatureExperimentSnapshot>;
}): ExternalActionAdapter {
  return {
    async execute(context) {
      const parsed = GrowthBookExperimentActionRequestSchema.safeParse(
        context.action.request,
      );
      if (
        !parsed.success ||
        parsed.data.applicationId !== context.action.applicationId ||
        canonicalSha256(parsed.data) !== context.action.requestSha256
      ) {
        throw new ExternalActionExecutionError(
          "GrowthBook action request digest is invalid",
          "malformed",
          false,
          false,
        );
      }
      const request = parsed.data;
      if (request.operation !== request.mutation.operation) {
        throw new ExternalActionExecutionError(
          "GrowthBook action operation does not match its mutation",
          "malformed",
          false,
          false,
        );
      }
      try {
        const [application, connection] = await Promise.all([
          dependencies.loadApplication(request.applicationId),
          dependencies.connections.get(
            request.applicationId,
            request.integrationConnectionId,
          ),
        ]);
        if (
          application?.status !== "active" ||
          !application.externalActionsEnabled ||
          connection?.provider !== growthBookProvider ||
          !connection.enabled ||
          connection.health.status !== "healthy" ||
          !connection.secretRef ||
          connection.accountIdentity !==
            `${request.projectId}/${request.environmentId}`
        ) {
          throw new GrowthBookExperimentActionError(
            "GrowthBook write binding is no longer authorized",
            "authorization",
            "before_dispatch",
          );
        }
        if (
          !hasOperationCapability(connection.capabilities, request.operation)
        ) {
          throw new GrowthBookExperimentActionError(
            "GrowthBook write capability is not granted",
            "authorization",
            "before_dispatch",
          );
        }
        const credential = parseGrowthBookWriteCredential(
          dependencies.loadSecret(connection.secretRef),
        );
        const client = new GrowthBookExperimentActions(
          credential,
          dependencies.allowedHosts,
          dependencies.timeoutMs,
          dependencies.fetchImplementation,
          dependencies.logger,
        );
        const before = dependencies.readSnapshot
          ? await dependencies.readSnapshot(client, request, context.signal)
          : await readNormalized(client, request, context.signal);
        if (!sameRemoteScope(request, before)) {
          throw new GrowthBookExperimentActionError(
            "GrowthBook remote scope did not match the approved request",
            "conflict",
            "before_dispatch",
          );
        }
        if (
          before.identity.providerRevision !==
            request.expectedProviderRevision ||
          before.identity.assignmentConfigurationSha256 !==
            request.expectedAssignmentDigest
        ) {
          throw new GrowthBookExperimentActionError(
            "GrowthBook revision drifted before mutation",
            "conflict",
            "before_dispatch",
          );
        }
        const rollbackTarget =
          request.mutation.operation === "rollback_feature_revision"
            ? await client.readFeatureRevision(
                request.featureId,
                request.mutation.revision,
                context.signal,
              )
            : null;
        if (
          rollbackTarget &&
          !validRollbackTarget(
            rollbackTarget,
            request.featureId,
            request.mutation.operation === "rollback_feature_revision"
              ? request.mutation.revision
              : 0,
          )
        ) {
          throw new GrowthBookExperimentActionError(
            "GrowthBook rollback target was malformed",
            "malformed",
            "before_dispatch",
          );
        }
        const creation =
          request.mutation.operation === "create_experiment"
            ? await dispatchCreate(
                client,
                request,
                context.action.id,
                dependencies.results,
                context.signal,
              )
            : null;
        const response = creation
          ? creation.response
          : await dispatchOne(client, request, before, context.signal);
        let after: GrowthBookFeatureExperimentSnapshot;
        let revertedRevision: unknown = null;
        try {
          after = dependencies.readSnapshot
            ? await dependencies.readSnapshot(client, request, context.signal)
            : await readNormalized(client, request, context.signal);
          if (rollbackTarget) {
            revertedRevision = await client.readFeatureRevision(
              request.featureId,
              after.identity.providerRevision,
              context.signal,
            );
          }
        } catch (error) {
          throw new GrowthBookExperimentActionError(
            "GrowthBook readback failed after dispatch",
            "verification_failed",
            "after_dispatch",
            { cause: error },
          );
        }
        if (
          !sameRemoteScope(request, after) ||
          !achieved(
            request.operation,
            before,
            after,
            request.mutation,
            creation?.experimentId ?? null,
          ) ||
          (rollbackTarget &&
            !revertedRevisionMatches(
              rollbackTarget,
              revertedRevision,
              request.featureId,
              request.mutation.operation === "rollback_feature_revision"
                ? request.mutation.revision
                : 0,
              after.identity.providerRevision,
            ))
        ) {
          throw new GrowthBookExperimentActionError(
            "GrowthBook readback did not match the requested state",
            "verification_failed",
            "after_dispatch",
          );
        }
        if (creation && request.mutation.operation === "create_experiment") {
          await dependencies.results.recordCreateStep({
            applicationId: request.applicationId,
            externalActionId: context.action.id,
            step: "feature",
            eventType: "confirmed",
            requestSha256: creation.featureRequestSha256,
            providerExperimentId: creation.experimentId,
            providerResponseDigest: after.providerResponseDigest,
          });
          await dependencies.results.insertBinding({
            applicationId: request.applicationId,
            lanternExperimentId: request.mutation.lanternExperimentId,
            integrationConnectionId: request.integrationConnectionId,
            providerExperimentId: creation.experimentId,
            projectId: request.projectId,
            environmentId: request.environmentId,
            featureId: request.featureId,
            createdByActionId: context.action.id,
          });
        }
        const evidenceId = randomUUID();
        const digest = providerResponseDigest(response);
        const now = new Date().toISOString();
        const evidenceContent = {
          assignmentDigest: after.identity.assignmentConfigurationSha256,
          operation: request.operation,
          providerResponseDigest: digest,
          providerRevision: after.identity.providerRevision,
          status: after.status,
        };
        await dependencies.evidence.record(
          parseCompanyDefinition<Evidence>("Evidence", {
            applicationId: request.applicationId,
            artifactId: null,
            causationId: context.action.causationId,
            companyId: context.action.companyId,
            confidence: 1,
            content: evidenceContent,
            contentSha256: canonicalSha256(evidenceContent),
            correlationId: request.proposalId,
            createdAt: now,
            createdBy: { id: "growthbook-experiment-action", kind: "service" },
            expiresAt: null,
            id: evidenceId,
            observedAt: now,
            provenance: [
              {
                contentSha256: digest,
                kind: "upstream",
                observedAt: now,
                source: `integration:${growthBookProvider}:${connection.id}`,
              },
            ],
            schemaVersion: "1.0.0",
            sensitivity: "internal",
            source: "growthbook:experiment_result",
            traceId: context.action.traceId,
            type: "evidence",
          }),
        );
        await dependencies.results.insertResult({
          applicationId: request.applicationId,
          externalActionId: context.action.id,
          id: randomUUID(),
          outcome: "succeeded",
          proposalId: request.proposalId,
          proposalRevision: request.proposalRevision,
          providerResponseDigest: digest,
          result: {
            assignmentDigest: after.identity.assignmentConfigurationSha256,
            status: after.status,
          },
          resultingEvidenceId: evidenceId,
        });
        return {
          providerReference:
            after.identity.experimentId ?? after.identity.featureId,
          response: {
            evidenceId,
            providerResponseDigest: digest,
            status: after.status,
          },
        };
      } catch (error) {
        throw toExecutionError(error);
      }
    },
  };
}

function hasOperationCapability(
  capabilities: readonly string[],
  operation: string,
): boolean {
  if (
    !capabilities.includes(growthBookExperimentsReadCapability) ||
    !capabilities.includes(growthBookFeaturesReadCapability)
  ) {
    return false;
  }
  if (operation === "rollback_feature_revision") {
    return capabilities.includes(growthBookFeaturesRollbackCapability);
  }
  if (operation === "create_experiment") {
    return (
      capabilities.includes(growthBookExperimentsWriteCapability) &&
      capabilities.includes(growthBookFeaturesWriteCapability)
    );
  }
  return capabilities.includes(growthBookExperimentsWriteCapability);
}

function sameTrafficSplit(
  actual: readonly { variationId: string; weight: number }[],
  expected: readonly { variationId: string; weight: number }[],
): boolean {
  if (actual.length !== expected.length) return false;
  const left = [...actual].sort((a, b) =>
    a.variationId.localeCompare(b.variationId),
  );
  const right = [...expected].sort((a, b) =>
    a.variationId.localeCompare(b.variationId),
  );
  for (let index = 0; index < left.length; index += 1) {
    const item = left[index];
    const other = right[index];
    if (
      item?.variationId !== other?.variationId ||
      item?.weight !== other?.weight
    ) {
      return false;
    }
  }
  return true;
}

async function dispatchOne(
  client: GrowthBookExperimentActions,
  request: ReturnType<typeof GrowthBookExperimentActionRequestSchema.parse>,
  before: GrowthBookFeatureExperimentSnapshot,
  signal: AbortSignal,
): Promise<unknown> {
  const mutation = request.mutation;
  if (mutation.operation === "create_experiment") {
    throw new GrowthBookExperimentActionError(
      "GrowthBook create requires a separate experiment and feature link",
      "unsupported",
      "before_dispatch",
    );
  }
  if (mutation.operation === "rollback_feature_revision") {
    return client.revertFeature(
      request.featureId,
      { comment: mutation.comment, revision: mutation.revision },
      signal,
    );
  }
  if (!request.experimentId) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook experiment id is required",
      "malformed",
      "before_dispatch",
    );
  }
  if (mutation.operation === "stop_experiment") {
    return client.stopExperiment(
      request.experimentId,
      { reason: mutation.reason, results: mutation.results },
      signal,
    );
  }
  if (!before.activePhase) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook experiment has no current phase to change",
      "conflict",
      "before_dispatch",
    );
  }
  const phases = phasesBody(before, mutation);
  return client.updatePhases(request.experimentId, phases, signal);
}

async function dispatchCreate(
  client: GrowthBookExperimentActions,
  request: ReturnType<typeof GrowthBookExperimentActionRequestSchema.parse>,
  actionId: string,
  store: Pick<PostgresGrowthBookExperimentStore, "recordCreateStep">,
  signal: AbortSignal,
): Promise<{
  experimentId: string;
  featureRequestSha256: string;
  response: unknown;
}> {
  const mutation = request.mutation;
  if (mutation.operation !== "create_experiment") {
    throw new GrowthBookExperimentActionError(
      "GrowthBook create mutation was missing",
      "malformed",
      "before_dispatch",
    );
  }
  const experimentBody = {
    trackingKey: mutation.trackingKey,
    name: mutation.trackingKey,
    project: request.projectId,
    hypothesis: mutation.hypothesis,
    status: "draft",
    hashAttribute: mutation.hashAttribute,
    hashVersion: mutation.hashVersion,
    variations: mutation.variations.map((variation) => ({
      id: variation.id,
      key: variation.key,
      name: variation.name,
    })),
    phases: [
      {
        name: "initial",
        dateStarted: mutation.plannedStart,
        coverage: mutation.coverage,
        targetingCondition: mutation.targetingCondition,
        trafficSplit: mutation.variations.map((variation) => ({
          variationId: variation.id,
          weight: 1 / mutation.variations.length,
        })),
      },
    ],
  };
  const experimentRequestSha256 = canonicalSha256(experimentBody);
  // A recorded intent may outlive a crash or an ambiguous provider response.
  // The unique step key prevents a replay; any later error is reconciliation.
  await store.recordCreateStep({
    applicationId: request.applicationId,
    externalActionId: actionId,
    step: "experiment",
    eventType: "intent",
    requestSha256: experimentRequestSha256,
    providerExperimentId: null,
    providerResponseDigest: null,
  });
  let experimentResponse: unknown;
  try {
    experimentResponse = await client.createExperiment(experimentBody, signal);
  } catch (error) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook experiment create needs reconciliation after intent was recorded",
      "verification_failed",
      "after_dispatch",
      { cause: error },
    );
  }
  const experimentId = record(record(experimentResponse)?.experiment)?.id;
  if (typeof experimentId !== "string" || !experimentId) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook create response did not contain an experiment id",
      "malformed",
      "after_dispatch",
    );
  }
  await store.recordCreateStep({
    applicationId: request.applicationId,
    externalActionId: actionId,
    step: "experiment",
    eventType: "response",
    requestSha256: experimentRequestSha256,
    providerExperimentId: experimentId,
    providerResponseDigest: providerResponseDigest(experimentResponse),
  });
  let observed: unknown;
  try {
    observed = await client.readExperiment(experimentId, signal);
    if (!createdExperimentMatches(observed, experimentId, request, mutation)) {
      throw new Error("created experiment did not match the approved request");
    }
  } catch (error) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook experiment creation could not be verified",
      "verification_failed",
      "after_dispatch",
      { cause: error },
    );
  }
  await store.recordCreateStep({
    applicationId: request.applicationId,
    externalActionId: actionId,
    step: "experiment",
    eventType: "confirmed",
    requestSha256: experimentRequestSha256,
    providerExperimentId: experimentId,
    providerResponseDigest: providerResponseDigest(observed),
  });

  const featureBody = {
    id: request.featureId,
    project: request.projectId,
    valueType: mutation.valueType,
    defaultValue: mutation.defaultValue,
    environments: { [request.environmentId]: { enabled: false } },
    rules: [
      {
        type: "experiment-ref",
        experimentId,
        condition: "{}",
        allEnvironments: false,
        environments: [request.environmentId],
        variations: mutation.variations.map((variation) => ({
          variationId: variation.id,
          value: variation.value,
        })),
      },
    ],
  };
  const featureRequestSha256 = canonicalSha256(featureBody);
  await store.recordCreateStep({
    applicationId: request.applicationId,
    externalActionId: actionId,
    step: "feature",
    eventType: "intent",
    requestSha256: featureRequestSha256,
    providerExperimentId: experimentId,
    providerResponseDigest: null,
  });
  let response: unknown;
  try {
    response = await client.createFeature(featureBody, signal);
  } catch (error) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook feature link needs reconciliation after intent was recorded",
      "verification_failed",
      "after_dispatch",
      { cause: error },
    );
  }
  await store.recordCreateStep({
    applicationId: request.applicationId,
    externalActionId: actionId,
    step: "feature",
    eventType: "response",
    requestSha256: featureRequestSha256,
    providerExperimentId: experimentId,
    providerResponseDigest: providerResponseDigest(response),
  });
  return { experimentId, featureRequestSha256, response };
}

function createdExperimentMatches(
  response: unknown,
  experimentId: string,
  request: ReturnType<typeof GrowthBookExperimentActionRequestSchema.parse>,
  mutation: Extract<
    ReturnType<
      typeof GrowthBookExperimentActionRequestSchema.parse
    >["mutation"],
    { operation: "create_experiment" }
  >,
): boolean {
  const experiment = record(record(response)?.experiment);
  const phases = Array.isArray(experiment?.phases) ? experiment.phases : [];
  const phase = record(phases[0]);
  const actualVariations = Array.isArray(experiment?.variations)
    ? experiment.variations.map((item) => {
        const row = record(item);
        return {
          id: row?.variationId ?? row?.id,
          key: row?.key,
          name: row?.name,
        };
      })
    : null;
  return (
    experiment?.id === experimentId &&
    experiment.project === request.projectId &&
    experiment.trackingKey === mutation.trackingKey &&
    experiment.status === "draft" &&
    experiment.hashAttribute === mutation.hashAttribute &&
    experiment.hashVersion === mutation.hashVersion &&
    canonicalSha256(actualVariations) ===
      canonicalSha256(
        mutation.variations.map(({ id, key, name }) => ({ id, key, name })),
      ) &&
    phase?.name === "initial" &&
    phase.dateStarted === mutation.plannedStart &&
    phase.coverage === mutation.coverage &&
    phase.targetingCondition === mutation.targetingCondition &&
    Array.isArray(phase.trafficSplit) &&
    sameTrafficSplit(
      phase.trafficSplit as Array<{ variationId: string; weight: number }>,
      mutation.variations.map((variation) => ({
        variationId: variation.id,
        weight: 1 / mutation.variations.length,
      })),
    )
  );
}

function phasesBody(
  before: GrowthBookFeatureExperimentSnapshot,
  mutation: ReturnType<
    typeof GrowthBookExperimentActionRequestSchema.parse
  >["mutation"],
): Record<string, unknown>[] {
  const current = before.activePhase;
  if (!current) return [];
  const historical = before.historicalPhases.map(phasePayload);
  if (mutation.operation === "change_allocation") {
    const next = phasePayload({
      ...current,
      coverage: mutation.coverage,
      dateEnded: null,
      dateStarted: mutation.phaseStartedAt,
      name: mutation.phaseName,
      trafficSplit: mutation.trafficSplit,
    });
    if (mutation.phaseChange === "update_current") return [...historical, next];
    return [
      ...historical,
      phasePayload({ ...current, dateEnded: mutation.phaseStartedAt }),
      next,
    ];
  }
  if (mutation.operation === "change_targeting") {
    const next = phasePayload({
      ...current,
      dateEnded: null,
      dateStarted: mutation.phaseStartedAt,
      name: mutation.phaseName,
      targetingCondition: mutation.targetingCondition,
    });
    if (mutation.phaseChange === "update_current") return [...historical, next];
    return [
      ...historical,
      phasePayload({ ...current, dateEnded: mutation.phaseStartedAt }),
      next,
    ];
  }
  throw new GrowthBookExperimentActionError(
    "GrowthBook operation is not a phase change",
    "unsupported",
    "before_dispatch",
  );
}

function phasePayload(
  phase: NonNullable<GrowthBookFeatureExperimentSnapshot["activePhase"]>,
) {
  return {
    coverage: phase.coverage,
    dateEnded: phase.dateEnded,
    dateStarted: phase.dateStarted,
    name: phase.name,
    targetingCondition: phase.targetingCondition,
    trafficSplit: phase.trafficSplit,
  };
}

async function readNormalized(
  client: GrowthBookExperimentActions,
  request: ReturnType<typeof GrowthBookExperimentActionRequestSchema.parse>,
  signal: AbortSignal,
): Promise<GrowthBookFeatureExperimentSnapshot> {
  const snapshot = await readGrowthBookSnapshot(
    client,
    {
      applicationId: request.applicationId,
      connectionId: request.integrationConnectionId,
      environmentId: request.environmentId,
      featureId: request.featureId,
      projectId: request.projectId,
    },
    signal,
  );
  return {
    ...snapshot,
    identity: {
      ...snapshot.identity,
      assignmentConfigurationSha256: assignmentDigest({
        experimentId: snapshot.identity.experimentId,
        featureId: snapshot.identity.featureId,
        phase: snapshot.activePhase,
        status: snapshot.status,
        variations: snapshot.variations,
      }),
    },
  };
}

function achieved(
  operation: string,
  before: GrowthBookFeatureExperimentSnapshot,
  after: GrowthBookFeatureExperimentSnapshot,
  mutation: ReturnType<
    typeof GrowthBookExperimentActionRequestSchema.parse
  >["mutation"],
  createdExperimentId: string | null,
): boolean {
  if (
    operation === "create_experiment" &&
    mutation.operation === "create_experiment"
  ) {
    const phase = after.activePhase;
    return (
      before.status === "absent" &&
      createdExperimentId !== null &&
      after.identity.experimentId === createdExperimentId &&
      after.identity.providerRevision > 0 &&
      after.status === "draft" &&
      !after.environmentEnabled &&
      after.featureValueType === mutation.valueType &&
      after.historicalPhases.length === 0 &&
      canonicalSha256(after.variations) ===
        canonicalSha256(mutation.variations) &&
      phase !== null &&
      phase.name === "initial" &&
      phase.dateStarted === mutation.plannedStart &&
      phase.coverage === mutation.coverage &&
      phase.targetingCondition === mutation.targetingCondition &&
      phase.hashAttribute === mutation.hashAttribute &&
      phase.hashVersion === mutation.hashVersion &&
      sameTrafficSplit(
        phase.trafficSplit,
        mutation.variations.map((variation) => ({
          variationId: variation.id,
          weight: 1 / mutation.variations.length,
        })),
      )
    );
  }
  if (operation === "stop_experiment") {
    return after.status === "stopped" && after.activePhase === null;
  }
  if (
    operation === "rollback_feature_revision" &&
    mutation.operation === "rollback_feature_revision"
  ) {
    return after.identity.providerRevision > before.identity.providerRevision;
  }
  if (
    operation === "change_allocation" &&
    mutation.operation === "change_allocation"
  ) {
    return phaseAchieved(before, after, mutation);
  }
  if (
    operation === "change_targeting" &&
    mutation.operation === "change_targeting"
  ) {
    return phaseAchieved(before, after, mutation);
  }
  return false;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function validRollbackTarget(
  response: unknown,
  featureId: string,
  version: number,
): boolean {
  const target = record(record(response)?.revision);
  return (
    target?.featureId === featureId &&
    target.version === version &&
    Object.hasOwn(target, "defaultValue") &&
    Array.isArray(target.rules) &&
    record(target.environmentsEnabled) !== null
  );
}

function revertedRevisionMatches(
  targetResponse: unknown,
  resultResponse: unknown,
  featureId: string,
  targetVersion: number,
  resultVersion: number,
): boolean {
  const target = record(record(targetResponse)?.revision);
  const result = record(record(resultResponse)?.revision);
  const fields = [
    "defaultValue",
    "defaultValueConfig",
    "rules",
    "definitions",
    "environmentsEnabled",
    "envPrerequisites",
    "prerequisites",
  ] as const;
  return (
    target?.featureId === featureId &&
    result?.featureId === featureId &&
    target.version === targetVersion &&
    result.version === resultVersion &&
    resultVersion > targetVersion &&
    providerResponseDigest(fields.map((field) => target[field] ?? null)) ===
      providerResponseDigest(fields.map((field) => result[field] ?? null))
  );
}

function sameRemoteScope(
  request: ReturnType<typeof GrowthBookExperimentActionRequestSchema.parse>,
  snapshot: GrowthBookFeatureExperimentSnapshot,
): boolean {
  const identity = snapshot.identity;
  return (
    identity.applicationId === request.applicationId &&
    identity.integrationConnectionId === request.integrationConnectionId &&
    identity.projectId === request.projectId &&
    identity.environmentId === request.environmentId &&
    identity.featureId === request.featureId &&
    (request.operation === "create_experiment" ||
      request.operation === "rollback_feature_revision" ||
      identity.experimentId === request.experimentId)
  );
}

function phaseAchieved(
  before: GrowthBookFeatureExperimentSnapshot,
  after: GrowthBookFeatureExperimentSnapshot,
  mutation: Extract<
    ReturnType<
      typeof GrowthBookExperimentActionRequestSchema.parse
    >["mutation"],
    { operation: "change_allocation" | "change_targeting" }
  >,
): boolean {
  const original = before.activePhase;
  if (!original) return false;
  if (
    after.status !== before.status ||
    after.environmentEnabled !== before.environmentEnabled ||
    after.featureValueType !== before.featureValueType ||
    canonicalSha256(after.variations) !== canonicalSha256(before.variations)
  ) {
    return false;
  }
  const expected = phasesBody(before, mutation);
  const actual = [
    ...after.historicalPhases,
    ...(after.activePhase ? [after.activePhase] : []),
  ];
  if (actual.length !== expected.length) return false;
  return actual.every((phase, index) => {
    const wanted = expected[index];
    return (
      phase.name === wanted?.name &&
      phase.dateStarted === wanted.dateStarted &&
      phase.dateEnded === wanted.dateEnded &&
      phase.coverage === wanted.coverage &&
      phase.targetingCondition === wanted.targetingCondition &&
      phase.hashAttribute === original.hashAttribute &&
      phase.hashVersion === original.hashVersion &&
      sameTrafficSplit(
        phase.trafficSplit,
        wanted.trafficSplit as typeof phase.trafficSplit,
      )
    );
  });
}

function toExecutionError(error: unknown): ExternalActionExecutionError {
  if (error instanceof ExternalActionExecutionError) return error;
  if (error instanceof GrowthBookExperimentActionError) {
    const after = error.phase === "after_dispatch";
    return new ExternalActionExecutionError(
      error.message,
      error.code,
      !after && (error.code === "outage" || error.code === "rate_limit"),
      after,
      { cause: error },
    );
  }
  return new ExternalActionExecutionError(
    error instanceof Error
      ? error.message
      : "GrowthBook experiment action failed",
    "outage",
    false,
    true,
    { cause: error },
  );
}
