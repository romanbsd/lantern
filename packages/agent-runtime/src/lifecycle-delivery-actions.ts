import {
  DittofeedApiError,
  DittofeedCredentialError,
  parseDittofeedCredential,
  type LifecycleDeliveryPort,
  type LifecycleDeliveryProviderOutcome,
} from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  parseCompanyDefinition,
  type Evidence,
  type ExternalAction,
  type IntegrationConnection,
  type JsonValue,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  ApplicationControlsSchema,
  LifecycleAudienceDryRunEvidenceContentSchema,
  LifecycleDeliveryActionRequestSchema,
  LifecycleDeliveryExecutionResultSchema,
  LifecycleDeliveryObservationEvidenceContentSchema,
  LifecycleDeliveryObservationRequestSchema,
  dittofeedAdapterRevision,
  lifecycleDeliveryCapability,
  lifecycleDeliveryObserveCapability,
  lifecycleDeliveryPauseCapability,
  lifecycleDeliveryProvider,
  type ApplicationConfiguration,
  type ApplicationControls,
  type LifecycleDeliveryActionRequest,
  type LifecycleDeliveryObservation,
  type LifecycleDeliveryObservationRequest,
} from "@lantern/contracts";
import {
  buildLifecycleDeliveryObservationEvidenceContent,
  lifecycleDeliveryObservationDueAt,
  lifecycleDeliverySelectionPolicySha256,
} from "@lantern/core";
import {
  canonicalSha256,
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  PostgresLifecycleDeliveryStore,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type LifecycleDeliveryStore,
} from "@lantern/db";
import { deterministicUuid } from "./deterministic-id.js";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapter,
  type ExternalActionAdapterRegistry,
} from "./external-action-runtime.js";

type ApplicationExecutionState = {
  id: string;
  companyId: string;
  status: "draft" | "active" | "paused" | "retired";
  controls: ApplicationControls;
  configuration: ApplicationConfiguration;
};

export function createLifecycleDeliveryActionAdapter(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  loadApplication(
    applicationId: string,
  ): Promise<ApplicationExecutionState | null>;
  evidence: Pick<PostgresEvidenceStore, "record" | "get">;
  lifecycleDelivery: Pick<
    LifecycleDeliveryStore,
    | "latestRevision"
    | "recordObservation"
    | "recordRevision"
    | "actionClaimExists"
  >;
  loadSecret(reference: string): string;
  port: LifecycleDeliveryPort;
  proposeObservation(
    action: ExternalAction,
    notBefore: string,
  ): Promise<ExternalAction>;
  now?: () => Date;
}): ExternalActionAdapter {
  const now = dependencies.now ?? ((): Date => new Date());
  return {
    execute: async ({ action, signal }) => {
      const parsed = LifecycleDeliveryActionRequestSchema.safeParse(
        action.request,
      );
      if (
        !parsed.success ||
        canonicalSha256(parsed.data) !== action.requestSha256
      ) {
        throw permanent(
          "invalid_lifecycle_delivery_request",
          "Lifecycle delivery request digest is invalid",
        );
      }
      const request = parsed.data;
      const isPause = request.command.kind === "pause_journey";
      const expectedCapability = isPause
        ? lifecycleDeliveryPauseCapability
        : lifecycleDeliveryCapability;
      if (action.capability !== expectedCapability) {
        throw permanent(
          "lifecycle_delivery_scope_mismatch",
          "Lifecycle delivery request is outside its approved scope",
        );
      }
      if (
        request.selectionPolicySha256 !==
        lifecycleDeliverySelectionPolicySha256(request.journey)
      ) {
        throw permanent(
          "lifecycle_delivery_policy_mismatch",
          "Lifecycle delivery request selection policy digest is invalid",
        );
      }

      const [application, connection] = await Promise.all([
        dependencies.loadApplication(action.applicationId),
        dependencies.connections.get(
          action.applicationId,
          request.connectionId,
        ),
      ]);
      if (!application) {
        throw permanent(
          "lifecycle_delivery_unauthorized",
          "Application is not authorized for lifecycle delivery",
        );
      }
      const authorizedConnection = requireExecutionAuthority(
        action,
        application,
        connection,
        !isPause,
        isPause,
      );

      // A delivery action can only exist if the authoritative command service
      // created it together with a command claim, so dynamic proposals that
      // bypass readiness and idempotency controls are refused here.
      if (
        !(await dependencies.lifecycleDelivery.actionClaimExists(
          action.applicationId,
          action.id,
        ))
      ) {
        throw permanent(
          "lifecycle_delivery_unclaimed",
          "Lifecycle delivery action has no command-service claim",
        );
      }

      await requireCurrentRevision(
        dependencies.lifecycleDelivery,
        action.applicationId,
        request,
      );
      // Pausing selects no recipients, so audience readiness and freshness must
      // not block a shutdown.
      if (!isPause) {
        const audienceEvidenceId = request.audienceEvidenceId;
        if (!audienceEvidenceId) {
          throw permanent(
            "invalid_lifecycle_delivery_request",
            "Lifecycle delivery command requires audience evidence",
          );
        }
        await requireApprovedAudience(
          dependencies.evidence,
          action.applicationId,
          request,
          audienceEvidenceId,
          now().toISOString(),
        );
      }

      let credential;
      try {
        credential = parseDittofeedCredential(
          dependencies.loadSecret(authorizedConnection.secretRef),
        );
      } catch (error) {
        if (
          error instanceof SecretResolutionError ||
          error instanceof DittofeedCredentialError
        ) {
          throw permanent(
            "credential_unavailable",
            "Dittofeed credential is unavailable",
          );
        }
        throw error;
      }

      let outcome: LifecycleDeliveryProviderOutcome;
      try {
        outcome = await dispatch(
          dependencies.port,
          request,
          credential,
          action.idempotencyKey,
          signal,
        );
      } catch (error) {
        if (error instanceof DittofeedApiError) {
          throw new ExternalActionExecutionError(
            error.message,
            `dittofeed_${error.kind}`,
            error.retryable,
            error.outcomeUnknown,
            { cause: error },
          );
        }
        throw error;
      }

      // A journey revision becomes authoritative only after the provider
      // confirms the create, so a failed create stays retryable.
      if (request.command.kind === "create_journey") {
        const audienceEvidenceId = request.audienceEvidenceId;
        if (!audienceEvidenceId) {
          throw permanent(
            "invalid_lifecycle_delivery_request",
            "Journey create requires audience evidence",
          );
        }
        try {
          await dependencies.lifecycleDelivery.recordRevision({
            applicationId: action.applicationId,
            connectionId: request.connectionId,
            journeyKey: request.journey.journeyKey,
            revision: request.journey.revision,
            selectionPolicySha256: request.selectionPolicySha256,
            audienceEvidenceId,
            journey: request.journey,
            requestId: `lifecycle-revision:${request.connectionId}:${request.journey.journeyKey}:${String(request.journey.revision)}`,
            requestSha256: canonicalSha256({
              journey: request.journey,
              selectionPolicySha256: request.selectionPolicySha256,
            }),
            createdBy: action.createdBy.id,
          });
        } catch (error) {
          throw new ExternalActionExecutionError(
            "Dittofeed created the journey but Lantern could not record its revision",
            "lifecycle_delivery_revision_persistence_failed",
            true,
            false,
            { cause: error },
          );
        }
      }

      if (outcome.observation) {
        try {
          const evidenceId = await persistObservationEvidence(
            dependencies.evidence,
            {
              actionId: action.id,
              companyId: action.companyId,
              applicationId: action.applicationId,
              traceId: action.traceId,
              correlationId: action.correlationId ?? action.id,
              revision: request.journey.revision,
              observation: outcome.observation,
              createdAt: now().toISOString(),
            },
          );
          await dependencies.lifecycleDelivery.recordObservation({
            applicationId: action.applicationId,
            actionId: action.id,
            journeyKey: request.journey.journeyKey,
            journeyRevision: request.journey.revision,
            commandKind: request.kind,
            observation: outcome.observation,
            evidenceId,
          });
        } catch (error) {
          // The provider mutation is known to have succeeded; a local write
          // failure is retryable and safe to re-run under the forwarded
          // provider idempotency key.
          throw new ExternalActionExecutionError(
            "Dittofeed accepted the lifecycle command but Lantern could not persist its observation",
            "lifecycle_delivery_observation_persistence_failed",
            true,
            false,
            { cause: error },
          );
        }
      }

      if (request.command.kind === "schedule_cohort") {
        const observeRequest = buildObservationRequest(
          request,
          outcome.scheduleReference,
        );
        const observeAction = buildObservationAction(
          action,
          observeRequest,
          now().toISOString(),
        );
        const notBefore = lifecycleDeliveryObservationDueAt(
          request.journey,
          request.command.scheduledAt,
        );
        let observationError: unknown;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            await dependencies.proposeObservation(observeAction, notBefore);
            observationError = undefined;
            break;
          } catch (error) {
            observationError = error;
            await new Promise((resolve) =>
              setTimeout(resolve, 50 * (attempt + 1)),
            );
          }
        }
        if (observationError) {
          // Retryable: the forwarded provider idempotency key makes the
          // re-dispatched schedule a no-op, so the outbox is not lost.
          throw new ExternalActionExecutionError(
            "Dittofeed accepted the scheduled cohort but Lantern could not schedule its outcome observation",
            "lifecycle_delivery_observation_schedule_failed",
            true,
            false,
            { cause: observationError },
          );
        }
      }

      const reference = outcome.scheduleReference ?? providerReference(request);
      return {
        response: LifecycleDeliveryExecutionResultSchema.parse({
          provider: lifecycleDeliveryProvider,
          kind: request.kind,
          providerJourneyId: outcome.providerJourneyId,
          providerReference: reference,
          observedAt: outcome.observedAt,
          reconciled: true,
          observation: outcome.observation,
        }),
        providerReference: reference,
      };
    },
  };
}

function buildObservationRequest(
  request: LifecycleDeliveryActionRequest,
  scheduleReference: string | null,
): LifecycleDeliveryObservationRequest {
  return {
    connectionId: request.connectionId,
    journeyKey: request.journey.journeyKey,
    journeyRevision: request.journey.revision,
    providerReference: scheduleReference ?? providerReference(request),
    scheduleReference,
  };
}

function buildObservationAction(
  action: ExternalAction,
  observeRequest: LifecycleDeliveryObservationRequest,
  createdAt: string,
): ExternalAction {
  const requestSha256 = canonicalSha256(observeRequest);
  return parseCompanyDefinition<ExternalAction>("ExternalAction", {
    id: deterministicUuid(`lifecycle-delivery-observe:${action.id}`),
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId: action.companyId,
    applicationId: action.applicationId,
    createdAt,
    createdBy: { kind: "service", id: "lifecycle-delivery" },
    traceId: action.traceId,
    causationId: action.id,
    correlationId: action.correlationId ?? action.id,
    provenance: [
      {
        kind: "tool",
        source: lifecycleDeliveryProvider,
        observedAt: createdAt,
        contentSha256: requestSha256,
      },
    ],
    runId: action.runId,
    capability: lifecycleDeliveryObserveCapability,
    riskClass: 0,
    status: "approved",
    request: observeRequest as JsonValue,
    requestSha256,
    idempotencyKey: `${action.idempotencyKey}:observe`,
    approvalId: null,
    providerReference: null,
  });
}

export function createLifecycleDeliveryObservationActionAdapter(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  loadApplication(
    applicationId: string,
  ): Promise<ApplicationExecutionState | null>;
  evidence: Pick<PostgresEvidenceStore, "record">;
  lifecycleDelivery: Pick<LifecycleDeliveryStore, "recordObservation">;
  loadSecret(reference: string): string;
  port: LifecycleDeliveryPort;
  now?: () => Date;
}): ExternalActionAdapter {
  const now = dependencies.now ?? ((): Date => new Date());
  return {
    execute: async ({ action, signal }) => {
      const parsed = LifecycleDeliveryObservationRequestSchema.safeParse(
        action.request,
      );
      if (
        !parsed.success ||
        canonicalSha256(parsed.data) !== action.requestSha256
      ) {
        throw permanent(
          "invalid_lifecycle_delivery_observation_request",
          "Lifecycle delivery observation request digest is invalid",
        );
      }
      const request = parsed.data;
      if (action.capability !== lifecycleDeliveryObserveCapability) {
        throw permanent(
          "lifecycle_delivery_scope_mismatch",
          "Lifecycle delivery observation is outside its approved scope",
        );
      }
      const [application, connection] = await Promise.all([
        dependencies.loadApplication(action.applicationId),
        dependencies.connections.get(
          action.applicationId,
          request.connectionId,
        ),
      ]);
      if (!application) {
        throw permanent(
          "lifecycle_delivery_unauthorized",
          "Application is not authorized for lifecycle delivery",
        );
      }
      const authorizedConnection = requireExecutionAuthority(
        action,
        application,
        connection,
        false,
        true,
      );
      let credential;
      try {
        credential = parseDittofeedCredential(
          dependencies.loadSecret(authorizedConnection.secretRef),
        );
      } catch (error) {
        if (
          error instanceof SecretResolutionError ||
          error instanceof DittofeedCredentialError
        ) {
          throw permanent(
            "credential_unavailable",
            "Dittofeed credential is unavailable",
          );
        }
        throw error;
      }

      let observation: LifecycleDeliveryObservation;
      try {
        observation = await dependencies.port.fetchObservation({
          connectionId: request.connectionId,
          journeyKey: request.journeyKey,
          scheduleReference: request.scheduleReference,
          credential,
          signal,
        });
      } catch (error) {
        if (error instanceof DittofeedApiError) {
          throw new ExternalActionExecutionError(
            error.message,
            `dittofeed_${error.kind}`,
            error.retryable,
            error.outcomeUnknown,
            { cause: error },
          );
        }
        throw error;
      }

      try {
        const evidenceId = await persistObservationEvidence(
          dependencies.evidence,
          {
            actionId: action.id,
            companyId: action.companyId,
            applicationId: action.applicationId,
            traceId: action.traceId,
            correlationId: action.correlationId ?? action.id,
            revision: request.journeyRevision,
            observation,
            createdAt: now().toISOString(),
          },
        );
        await dependencies.lifecycleDelivery.recordObservation({
          applicationId: action.applicationId,
          actionId: action.id,
          journeyKey: request.journeyKey,
          journeyRevision: request.journeyRevision,
          commandKind: "schedule_cohort",
          observation,
          evidenceId,
        });
      } catch (error) {
        throw new ExternalActionExecutionError(
          "Lantern read the provider observation but could not persist it",
          "lifecycle_delivery_observation_persistence_failed",
          true,
          false,
          { cause: error },
        );
      }

      // Aggregates can lag delivery; retain the no-data evidence but retry
      // within the runtime's bounded attempt budget before giving up.
      if (observation.status === "no_data") {
        throw new ExternalActionExecutionError(
          "Delivery aggregates are not yet available",
          "lifecycle_delivery_observation_pending",
          true,
          false,
        );
      }

      return {
        response: {
          provider: lifecycleDeliveryProvider,
          kind: "observe",
          providerReference: request.providerReference,
          observedAt: observation.observedAt,
          reconciled: true,
          observationStatus: observation.status,
        },
        providerReference: request.providerReference,
      };
    },
  };
}

export function registerLifecycleDeliveryActionAdapter(
  registry: ExternalActionAdapterRegistry,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  port: LifecycleDeliveryPort,
  proposeObservation: (
    action: ExternalAction,
    notBefore: string,
  ) => Promise<ExternalAction>,
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  const loadApplication = async (
    applicationId: string,
  ): Promise<ApplicationExecutionState | null> => {
    const rows = await database.sql<
      Array<{
        id: string;
        company_id: string;
        status: ApplicationExecutionState["status"];
        controls: unknown;
        configuration: unknown;
      }>
    >`
      SELECT app.id::text,
             app.company_id::text,
             app.status,
             jsonb_build_object(
               'externalActionsEnabled', controls.external_actions_enabled,
               'modelActionsEnabled', controls.model_actions_enabled,
               'publishingEnabled', controls.publishing_enabled
             ) AS controls,
             configuration.configuration
        FROM applications app
        JOIN application_controls controls ON controls.application_id = app.id
        JOIN application_configurations configuration ON configuration.application_id = app.id
       WHERE app.id = ${applicationId}
       LIMIT 1
    `;
    const row = rows[0];
    return row
      ? {
          id: row.id,
          companyId: row.company_id,
          status: row.status,
          controls: ApplicationControlsSchema.parse(row.controls),
          configuration: ApplicationConfigurationSchema.parse(
            row.configuration,
          ),
        }
      : null;
  };
  const loadSecret = (reference: string): string =>
    resolveSecret(environment, { name: reference, maxBytes: 65_536 }).reveal();

  const deliveryAdapter = createLifecycleDeliveryActionAdapter({
    connections,
    loadApplication,
    evidence: new PostgresEvidenceStore(database.sql),
    lifecycleDelivery: new PostgresLifecycleDeliveryStore(database.sql),
    loadSecret,
    port,
    proposeObservation,
  });
  registry.register(lifecycleDeliveryCapability, deliveryAdapter, {
    retryAfterExpiredLease: true,
  });
  // Pausing stays claimable while the application is paused or publishing is
  // disabled so an approved shutdown can always stop a running provider journey.
  registry.register(lifecycleDeliveryPauseCapability, deliveryAdapter, {
    retryAfterExpiredLease: true,
    shutdownSafe: true,
  });
  registry.register(
    lifecycleDeliveryObserveCapability,
    createLifecycleDeliveryObservationActionAdapter({
      connections,
      loadApplication,
      evidence: new PostgresEvidenceStore(database.sql),
      lifecycleDelivery: new PostgresLifecycleDeliveryStore(database.sql),
      loadSecret,
      port,
    }),
    { retryAfterExpiredLease: true, shutdownSafe: true },
  );
}

async function dispatch(
  port: LifecycleDeliveryPort,
  request: LifecycleDeliveryActionRequest,
  credential: Parameters<
    LifecycleDeliveryPort["createJourney"]
  >[0]["credential"],
  idempotencyKey: string,
  signal: AbortSignal,
): Promise<LifecycleDeliveryProviderOutcome> {
  const input = { request, credential, idempotencyKey, signal };
  switch (request.kind) {
    case "create_journey":
      return port.createJourney(input);
    case "update_journey":
      return port.updateJourney(input);
    case "pause_journey":
      return port.pauseJourney(input);
    case "test_send":
      return port.sendTest(input);
    case "schedule_cohort":
      return port.scheduleCohort(input);
  }
}

async function persistObservationEvidence(
  store: Pick<PostgresEvidenceStore, "record">,
  input: {
    actionId: string;
    companyId: string;
    applicationId: string;
    traceId: string;
    correlationId: string;
    revision: number;
    observation: LifecycleDeliveryObservation;
    createdAt: string;
  },
): Promise<string> {
  const content = LifecycleDeliveryObservationEvidenceContentSchema.parse(
    buildLifecycleDeliveryObservationEvidenceContent(input.observation),
  );
  const contentSha256 = canonicalSha256(content);
  const evidence = parseCompanyDefinition<Evidence>("Evidence", {
    id: deterministicUuid(
      `lifecycle-delivery-observation:${input.actionId}:${input.observation.providerSnapshotId}:${contentSha256}`,
    ),
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: input.companyId,
    applicationId: input.applicationId,
    createdAt: input.createdAt,
    createdBy: { kind: "service", id: "lifecycle-delivery" },
    traceId: input.traceId,
    causationId: input.actionId,
    correlationId: input.correlationId,
    provenance: [
      {
        kind: "upstream",
        source: lifecycleDeliveryProvider,
        observedAt: input.observation.observedAt,
        contentSha256: input.observation.sourceSha256,
        revision: String(input.revision),
      },
    ],
    source: "lifecycle:delivery_observation",
    observedAt: input.observation.observedAt,
    content: content as JsonValue,
    contentSha256,
    confidence: 1,
    sensitivity: "internal",
    artifactId: null,
    expiresAt: null,
  });
  const stored = await store.record(evidence);
  return stored.id;
}

async function requireCurrentRevision(
  store: Pick<LifecycleDeliveryStore, "latestRevision">,
  applicationId: string,
  request: LifecycleDeliveryActionRequest,
): Promise<void> {
  // The create action establishes the revision; every other command must match
  // an already-established revision.
  if (request.command.kind === "create_journey") return;
  const latest = await store.latestRevision(
    applicationId,
    request.connectionId,
    request.journey.journeyKey,
  );
  if (
    latest?.revision !== request.journey.revision ||
    latest.selectionPolicySha256 !== request.selectionPolicySha256
  ) {
    throw permanent(
      "stale_lifecycle_delivery_revision",
      "The approved journey revision changed after approval",
    );
  }
}

async function requireApprovedAudience(
  evidenceStore: Pick<PostgresEvidenceStore, "get">,
  applicationId: string,
  request: LifecycleDeliveryActionRequest,
  audienceEvidenceId: string,
  evaluatedAt: string,
): Promise<void> {
  const evidence = await evidenceStore.get(applicationId, audienceEvidenceId);
  const sourceMatches = evidence?.source === "lifecycle:audience_dry_run";
  const digestMatches =
    evidence?.contentSha256 === request.audienceEvidenceSha256;
  const content = evidence
    ? LifecycleAudienceDryRunEvidenceContentSchema.safeParse(evidence.content)
    : null;
  if (
    !sourceMatches ||
    !digestMatches ||
    !content ||
    !content.success ||
    !content.data.decision.ready ||
    content.data.decision.selected !== request.audienceSelected ||
    content.data.dryRun.providerSnapshotId !==
      request.audienceProviderSnapshotId ||
    content.data.journey.connectionId !== request.connectionId ||
    lifecycleDeliverySelectionPolicySha256(content.data.journey) !==
      request.selectionPolicySha256 ||
    (request.command.kind === "schedule_cohort" &&
      request.command.cohortKey !== request.audienceProviderSnapshotId)
  ) {
    throw permanent(
      "stale_lifecycle_delivery_audience",
      "Approved audience evidence changed after approval",
    );
  }
  const observedAtMs = Date.parse(content.data.dryRun.observedAt);
  const evaluatedAtMs = Date.parse(evaluatedAt);
  const staleWindowMs =
    content.data.journey.frequencyCap.windowHours * 60 * 60 * 1_000;
  if (
    Number.isFinite(observedAtMs) &&
    Number.isFinite(evaluatedAtMs) &&
    evaluatedAtMs - observedAtMs > staleWindowMs
  ) {
    throw permanent(
      "stale_lifecycle_delivery_audience",
      "Approved audience snapshot is stale for the schedule window",
    );
  }
  if (request.command.kind === "schedule_cohort") {
    const scheduledAtMs = Date.parse(request.command.scheduledAt);
    // The approved snapshot must still be within the frequency-cap window at
    // the time the cohort actually sends, not just at execution time.
    if (
      Number.isFinite(scheduledAtMs) &&
      Number.isFinite(observedAtMs) &&
      scheduledAtMs - observedAtMs > staleWindowMs
    ) {
      throw permanent(
        "stale_lifecycle_delivery_audience",
        "Approved audience snapshot expires before the scheduled send",
      );
    }
    if (
      Number.isFinite(scheduledAtMs) &&
      Number.isFinite(evaluatedAtMs) &&
      scheduledAtMs <= evaluatedAtMs
    ) {
      throw permanent(
        "stale_lifecycle_delivery_schedule",
        "Scheduled cohort start time has already passed",
      );
    }
  }
}

function requireExecutionAuthority(
  action: Parameters<ExternalActionAdapter["execute"]>[0]["action"],
  application: ApplicationExecutionState,
  connection: IntegrationConnection | null,
  requirePublishing: boolean,
  allowInactiveApplication: boolean,
): IntegrationConnection & { secretRef: string } {
  if (
    !connection ||
    application.companyId !== action.companyId ||
    (!allowInactiveApplication && application.status !== "active") ||
    (!allowInactiveApplication &&
      !application.controls.externalActionsEnabled) ||
    (requirePublishing && !application.controls.publishingEnabled) ||
    connection.companyId !== action.companyId ||
    connection.applicationId !== action.applicationId ||
    connection.scope !== "application" ||
    connection.provider !== lifecycleDeliveryProvider ||
    !connection.enabled ||
    connection.health.status !== "healthy" ||
    connection.manifestRevision !== dittofeedAdapterRevision ||
    !connection.capabilities.includes(lifecycleDeliveryCapability) ||
    !connection.grantedScopes.includes("lifecycle.delivery.write") ||
    !connection.secretRef
  ) {
    throw permanent(
      "lifecycle_delivery_unauthorized",
      "Application or connection is not authorized for lifecycle delivery",
    );
  }
  return { ...connection, secretRef: connection.secretRef };
}

function providerReference(request: LifecycleDeliveryActionRequest): string {
  return `${request.connectionId}:${request.journey.journeyKey}`;
}

function permanent(
  code: string,
  message: string,
): ExternalActionExecutionError {
  return new ExternalActionExecutionError(message, code, false);
}
