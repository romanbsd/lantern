import {
  LIFECYCLE_DELIVERY_MAX_COHORT_SIZE,
  LIFECYCLE_DELIVERY_MAX_SCHEDULE_HORIZON_HOURS,
  LIFECYCLE_DELIVERY_OBSERVATION_SCHEMA_VERSION,
  dittofeedAdapterRevision,
  lifecycleDeliveryCapability,
  lifecycleDeliveryProvider,
  lifecycleDeliveryScope,
  type LifecycleDeliveryActionRequest,
  type LifecycleDeliveryCommand,
  type LifecycleDeliveryObservation,
  type LifecycleDeliveryObservationEvidenceContent,
  type LifecycleDeliveryPreview,
  type LifecycleDeliveryIssue,
  type LifecycleJourneyDraft,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

export const LIFECYCLE_DELIVERY_EVALUATOR_VERSION = "1.0.0";

/**
 * Digest of every M09-S01 journey field that can admit, suppress, or schedule a
 * recipient. A lifecycle mutation is bound to this digest so re-editing the
 * journey after approval cannot silently widen the audience.
 */
export function lifecycleDeliverySelectionPolicySha256(
  journey: LifecycleJourneyDraft,
): string {
  return canonicalSha256({
    journeyKey: journey.journeyKey,
    revision: journey.revision,
    connectionId: journey.connectionId,
    purpose: journey.purpose,
    channel: journey.channel,
    audience: journey.audience,
    consentPolicy: journey.consentPolicy,
    localePolicy: journey.localePolicy,
    frequencyCap: journey.frequencyCap,
    suppressionClasses: journey.suppressionClasses,
  });
}

/** Structural connection projection; keeps core free of persistence types. */
export type LifecycleDeliveryConnectionState = {
  id: string;
  provider: string;
  enabled: boolean;
  scope: "application" | "portfolio";
  capabilities: readonly string[];
  grantedScopes: readonly string[];
  manifestRevision: string;
  secretRef: string | null;
  health: { status: string };
};

export type LifecycleDeliveryApplicationState = {
  status: string;
  externalActionsEnabled: boolean;
  publishingEnabled: boolean;
};

export type LifecycleDeliveryAudienceState = {
  evidenceId: string;
  evidenceContentSha256: string;
  providerSnapshotId: string;
  observedAt: string;
  ready: boolean;
  selected: number;
  journey: LifecycleJourneyDraft;
};

function issue(
  code: string,
  path: string,
  message: string,
): LifecycleDeliveryIssue {
  return { code, path, message };
}

function sortIssues(
  issues: readonly LifecycleDeliveryIssue[],
): LifecycleDeliveryIssue[] {
  return [...issues].sort((a, b) => {
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    return 0;
  });
}

/**
 * Stable, application-scoped external provider journey identity. It namespaces
 * the journey key by the (application-scoped) connection so two applications
 * sharing a Dittofeed account can never address each other's journeys, and it
 * survives revisions.
 */
export function lifecycleDeliveryProviderJourneyId(
  journey: LifecycleJourneyDraft,
): string {
  return `${journey.connectionId}:${journey.journeyKey}`;
}

export function lifecycleDeliveryProviderReference(
  journey: LifecycleJourneyDraft,
): string {
  return lifecycleDeliveryProviderJourneyId(journey);
}

/**
 * Provider-neutral readiness gate. Every lifecycle mutation must pass this
 * before an `ExternalAction` is proposed, and the adapter re-runs the same
 * deterministic checks against current state before writing to Dittofeed.
 */
export function evaluateLifecycleDeliveryPreview(input: {
  journey: LifecycleJourneyDraft;
  application: LifecycleDeliveryApplicationState;
  connection: LifecycleDeliveryConnectionState;
  audience: LifecycleDeliveryAudienceState | null;
  audienceEvidenceId: string | null;
  command: LifecycleDeliveryCommand;
  latestApprovedRevision: number | null;
  evaluatedAt: string;
}): LifecycleDeliveryPreview {
  const { journey, connection, audience, command } = input;
  const issues: LifecycleDeliveryIssue[] = [];

  const selectionPolicySha256 = lifecycleDeliverySelectionPolicySha256(journey);
  // Pausing must remain possible while an application is paused or publishing
  // is disabled, so the shutdown path is never blocked by its own kill switch.
  const shutdownSafe = command.kind === "pause_journey";

  if (!shutdownSafe && input.application.status !== "active") {
    issues.push(
      issue(
        "application.not_active",
        "application",
        "Application must be active for lifecycle delivery",
      ),
    );
  }
  if (!shutdownSafe && !input.application.externalActionsEnabled) {
    issues.push(
      issue(
        "application.external_actions_disabled",
        "application",
        "Application external actions are disabled",
      ),
    );
  }
  if (!shutdownSafe && !input.application.publishingEnabled) {
    issues.push(
      issue(
        "application.publishing_disabled",
        "application",
        "Application publishing is disabled",
      ),
    );
  }

  const latest = input.latestApprovedRevision;
  if (shutdownSafe) {
    // A pause only makes sense against the exact approved revision the worker
    // will verify, otherwise the shutdown action can never execute.
    if (latest === null || journey.revision !== latest) {
      issues.push(
        issue(
          "journey.not_current",
          "journey.revision",
          "Pause must target the current approved journey revision",
        ),
      );
    }
  } else {
    if (command.kind === "create_journey" && latest !== null) {
      issues.push(
        issue(
          "journey.already_exists",
          "journey.revision",
          "Journey already exists; use an update for a new revision",
        ),
      );
    }
    if (
      command.kind === "update_journey" &&
      (latest === null || journey.revision < latest)
    ) {
      issues.push(
        issue(
          "journey.not_approved",
          "journey.revision",
          "Update requires an existing approved revision",
        ),
      );
    }
    if (
      (command.kind === "test_send" || command.kind === "schedule_cohort") &&
      (latest === null || journey.revision !== latest)
    ) {
      issues.push(
        issue(
          "journey.not_current",
          "journey.revision",
          "Command must target the current approved journey revision",
        ),
      );
    }
    if (latest !== null && journey.revision < latest) {
      issues.push(
        issue(
          "journey.superseded",
          "journey.revision",
          "A newer journey revision is already recorded for this connection",
        ),
      );
    }
  }

  if (connection.id !== journey.connectionId) {
    issues.push(
      issue(
        "connection.scope_mismatch",
        "connectionId",
        "Connection is not the journey connection",
      ),
    );
  }
  if (connection.scope !== "application") {
    issues.push(
      issue(
        "connection.scope_mismatch",
        "connectionId",
        "Connection must be application-scoped for lifecycle delivery",
      ),
    );
  }
  if (connection.provider !== lifecycleDeliveryProvider) {
    issues.push(
      issue(
        "connection.provider_mismatch",
        "connectionId",
        "Connection provider is not the lifecycle delivery provider",
      ),
    );
  }
  if (!connection.enabled) {
    issues.push(
      issue(
        "connection.disabled",
        "connectionId",
        "Integration connection is disabled",
      ),
    );
  }
  if (!connection.capabilities.includes(lifecycleDeliveryCapability)) {
    issues.push(
      issue(
        "connection.capability_missing",
        "connectionId",
        "Integration connection lacks the lifecycle delivery capability",
      ),
    );
  }
  if (!connection.grantedScopes.includes(lifecycleDeliveryScope)) {
    issues.push(
      issue(
        "connection.scope_missing",
        "connectionId",
        "Integration connection is missing the lifecycle delivery write scope",
      ),
    );
  }
  if (connection.health.status !== "healthy") {
    issues.push(
      issue(
        "connection.not_healthy",
        "connectionId",
        `Integration connection health is ${connection.health.status}; healthy is required`,
      ),
    );
  }
  if (connection.manifestRevision !== dittofeedAdapterRevision) {
    issues.push(
      issue(
        "connection.manifest_revision_mismatch",
        "connectionId",
        "Integration connection is not pinned to the reviewed adapter revision",
      ),
    );
  }
  if (!connection.secretRef) {
    issues.push(
      issue(
        "connection.secret_missing",
        "connectionId",
        "Integration connection has no credential to execute with",
      ),
    );
  }

  if (!shutdownSafe) {
    if (!audience) {
      issues.push(
        issue(
          "audience.evidence_missing",
          "audienceEvidenceId",
          "Approved audience dry-run evidence was not found for this application",
        ),
      );
    } else {
      if (!audience.ready) {
        issues.push(
          issue(
            "audience.evidence_not_ready",
            "audienceEvidenceId",
            "Audience dry-run evidence is not a ready decision",
          ),
        );
      }
      if (audience.selected <= 0) {
        issues.push(
          issue(
            "audience.no_data",
            "audienceEvidenceId",
            "Ready audience evidence reports no selected recipients",
          ),
        );
      }
      if (audience.journey.connectionId !== journey.connectionId) {
        issues.push(
          issue(
            "audience.connection_mismatch",
            "audienceEvidenceId",
            "Audience evidence was produced for a different connection",
          ),
        );
      }
      if (
        lifecycleDeliverySelectionPolicySha256(audience.journey) !==
        selectionPolicySha256
      ) {
        issues.push(
          issue(
            "audience.selection_policy_mismatch",
            "audienceEvidenceId",
            "Audience evidence was produced from a different journey selection policy",
          ),
        );
      }
      const observedAtMs = Date.parse(audience.observedAt);
      const evaluatedAtMs = Date.parse(input.evaluatedAt);
      const staleWindowMs = journey.frequencyCap.windowHours * 60 * 60 * 1_000;
      if (
        Number.isFinite(observedAtMs) &&
        Number.isFinite(evaluatedAtMs) &&
        evaluatedAtMs - observedAtMs > staleWindowMs
      ) {
        issues.push(
          issue(
            "audience.snapshot_stale",
            "audienceEvidenceId",
            "Audience snapshot is stale for the frequency-cap window",
          ),
        );
      }
      if (
        command.kind === "schedule_cohort" &&
        Number.isFinite(observedAtMs) &&
        Number.isFinite(Date.parse(command.scheduledAt)) &&
        Date.parse(command.scheduledAt) - observedAtMs > staleWindowMs
      ) {
        issues.push(
          issue(
            "audience.snapshot_stale",
            "command.scheduledAt",
            "Audience snapshot expires before the scheduled send",
          ),
        );
      }
    }
  }

  let cohortSize = 0;
  let scheduledAt: string | null = null;
  if (command.kind === "schedule_cohort") {
    cohortSize = command.cohortSize;
    scheduledAt = command.scheduledAt;
    if (cohortSize > LIFECYCLE_DELIVERY_MAX_COHORT_SIZE) {
      issues.push(
        issue(
          "cohort.exceeds_max",
          "command.cohortSize",
          `Cohort exceeds the ${String(LIFECYCLE_DELIVERY_MAX_COHORT_SIZE)} recipient ceiling`,
        ),
      );
    }
    if (audience && cohortSize > audience.selected) {
      issues.push(
        issue(
          "cohort.exceeds_audience",
          "command.cohortSize",
          "Cohort exceeds the selected dry-run audience",
        ),
      );
    }
    if (audience && command.cohortKey !== audience.providerSnapshotId) {
      issues.push(
        issue(
          "cohort.snapshot_mismatch",
          "command.cohortKey",
          "Cohort must be the exact provider snapshot approved by the dry run",
        ),
      );
    }
    const scheduledAtMs = Date.parse(command.scheduledAt);
    const evaluatedAtMs = Date.parse(input.evaluatedAt);
    if (
      Number.isFinite(scheduledAtMs) &&
      Number.isFinite(evaluatedAtMs) &&
      scheduledAtMs <= evaluatedAtMs
    ) {
      issues.push(
        issue(
          "schedule.not_future",
          "command.scheduledAt",
          "Scheduled cohort must start in the future",
        ),
      );
    }
    if (
      Number.isFinite(scheduledAtMs) &&
      Number.isFinite(evaluatedAtMs) &&
      scheduledAtMs - evaluatedAtMs >
        LIFECYCLE_DELIVERY_MAX_SCHEDULE_HORIZON_HOURS * 60 * 60 * 1_000
    ) {
      issues.push(
        issue(
          "schedule.beyond_horizon",
          "command.scheduledAt",
          "Scheduled cohort is beyond the allowed scheduling horizon",
        ),
      );
    }
  }

  return {
    ready: issues.length === 0,
    issues: sortIssues(issues),
    commandKind: command.kind,
    connectionId: journey.connectionId,
    journeyKey: journey.journeyKey,
    journeyRevision: journey.revision,
    selectionPolicySha256,
    audienceEvidenceId: input.audience?.evidenceId ?? input.audienceEvidenceId,
    audienceSelected: audience?.selected ?? 0,
    cohortSize,
    scheduledAt,
  };
}

export function buildLifecycleDeliveryActionRequest(input: {
  journey: LifecycleJourneyDraft;
  audience: LifecycleDeliveryAudienceState | null;
  command: LifecycleDeliveryCommand;
}): LifecycleDeliveryActionRequest {
  const audience = input.audience;
  return {
    kind: input.command.kind,
    connectionId: input.journey.connectionId,
    journey: input.journey,
    selectionPolicySha256: lifecycleDeliverySelectionPolicySha256(
      input.journey,
    ),
    audienceEvidenceId: audience?.evidenceId ?? null,
    audienceEvidenceSha256: audience?.evidenceContentSha256 ?? null,
    audienceProviderSnapshotId: audience?.providerSnapshotId ?? null,
    audienceSelected: audience?.selected ?? null,
    command: input.command,
  };
}

export function buildLifecycleDeliveryObservationEvidenceContent(
  observation: LifecycleDeliveryObservation,
): LifecycleDeliveryObservationEvidenceContent {
  return {
    ...observation,
    schemaVersion: LIFECYCLE_DELIVERY_OBSERVATION_SCHEMA_VERSION,
    epistemicStatus: "source_claim",
    captureMethod: "dittofeed",
    untrusted: true,
  };
}

/** Digest used for the action idempotency conflict check and provider reconciliation. */
export function lifecycleDeliveryActionRequestSha256(
  request: LifecycleDeliveryActionRequest,
): string {
  return canonicalSha256(request);
}

/** Earliest time a scheduled cohort's aggregate outcome should be read back. */
export function lifecycleDeliveryObservationDueAt(
  journey: LifecycleJourneyDraft,
  scheduledAt: string,
): string {
  const scheduledAtMs = Date.parse(scheduledAt);
  if (!Number.isFinite(scheduledAtMs)) return scheduledAt;
  const windowHours = journey.measurement.attributionWindowHours;
  return new Date(scheduledAtMs + windowHours * 60 * 60 * 1_000).toISOString();
}
