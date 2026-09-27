import type { Sql } from "postgres";
import type {
  GrowthBookExperimentMutation,
  GrowthBookFeatureExperimentSnapshot,
} from "@lantern/contracts";

export class GrowthBookProposalConflictError extends Error {
  override readonly name = "GrowthBookProposalConflictError";
}

export type GrowthBookProposalRow = {
  id: string;
  revision: number;
  requestSha256: string;
  status: "previewed" | "superseded" | "refused";
  previewDigest: string;
  previewEvidenceId: string;
  externalActionId: string | null;
  approvalId: string | null;
  snapshotId: string;
  proposal: unknown;
};

export type GrowthBookExperimentBinding = {
  applicationId: string;
  lanternExperimentId: string;
  integrationConnectionId: string;
  providerExperimentId: string;
  projectId: string;
  environmentId: string;
  featureId: string;
  createdByActionId: string;
};

export class PostgresGrowthBookExperimentStore {
  constructor(private readonly sql: Sql) {}

  async getBinding(
    applicationId: string,
    lanternExperimentId: string,
    requireSucceeded = false,
  ): Promise<GrowthBookExperimentBinding | null> {
    const rows = await this.sql<
      Array<{
        application_id: string;
        lantern_experiment_id: string;
        integration_connection_id: string;
        provider_experiment_id: string;
        project_id: string;
        environment_id: string;
        feature_id: string;
        created_by_action_id: string;
      }>
    >`
      SELECT binding.application_id::text, binding.lantern_experiment_id::text,
             binding.integration_connection_id::text, binding.provider_experiment_id,
             binding.project_id, binding.environment_id, binding.feature_id,
             binding.created_by_action_id::text
      FROM growthbook_experiment_bindings binding
      JOIN external_actions action
        ON action.application_id = binding.application_id
       AND action.id = binding.created_by_action_id
      WHERE binding.application_id = ${applicationId}
        AND binding.lantern_experiment_id = ${lanternExperimentId}
        AND (${!requireSucceeded} OR action.status = 'succeeded')
    `;
    const row = rows[0];
    return row
      ? {
          applicationId: row.application_id,
          lanternExperimentId: row.lantern_experiment_id,
          integrationConnectionId: row.integration_connection_id,
          providerExperimentId: row.provider_experiment_id,
          projectId: row.project_id,
          environmentId: row.environment_id,
          featureId: row.feature_id,
          createdByActionId: row.created_by_action_id,
        }
      : null;
  }

  async insertBinding(input: GrowthBookExperimentBinding): Promise<void> {
    await this.sql`
      INSERT INTO growthbook_experiment_bindings (
        application_id, lantern_experiment_id, integration_connection_id,
        provider_experiment_id, project_id, environment_id, feature_id,
        created_by_action_id
      ) SELECT
        ${input.applicationId}, ${input.lanternExperimentId},
        ${input.integrationConnectionId}, ${input.providerExperimentId},
        ${input.projectId}, ${input.environmentId}, ${input.featureId},
        ${input.createdByActionId}
      WHERE EXISTS (
        SELECT 1 FROM growthbook_experiment_create_step_events
         WHERE application_id = ${input.applicationId}
           AND external_action_id = ${input.createdByActionId}
           AND step = 'experiment' AND event_type = 'confirmed'
           AND provider_experiment_id = ${input.providerExperimentId}
      ) AND EXISTS (
        SELECT 1 FROM growthbook_experiment_create_step_events
         WHERE application_id = ${input.applicationId}
           AND external_action_id = ${input.createdByActionId}
           AND step = 'feature' AND event_type = 'confirmed'
           AND provider_experiment_id = ${input.providerExperimentId}
      )
      ON CONFLICT (application_id, lantern_experiment_id) DO NOTHING
    `;
    const stored = await this.getBinding(
      input.applicationId,
      input.lanternExperimentId,
    );
    if (
      !stored ||
      Object.entries(input).some(
        ([key, value]) =>
          stored[key as keyof GrowthBookExperimentBinding] !== value,
      )
    ) {
      throw new GrowthBookProposalConflictError(
        "GrowthBook experiment binding conflicts with the existing mapping",
      );
    }
  }

  async recordCreateStep(input: {
    applicationId: string;
    externalActionId: string;
    step: "experiment" | "feature";
    eventType: "intent" | "response" | "confirmed";
    requestSha256: string;
    providerExperimentId: string | null;
    providerResponseDigest: string | null;
  }): Promise<void> {
    await this.sql`
      INSERT INTO growthbook_experiment_create_step_events (
        application_id, external_action_id, step, event_type, request_sha256,
        provider_experiment_id, provider_response_digest
      ) VALUES (
        ${input.applicationId}, ${input.externalActionId}, ${input.step},
        ${input.eventType}, ${input.requestSha256},
        ${input.providerExperimentId}, ${input.providerResponseDigest}
      )
    `;
  }

  async insertSnapshot(
    applicationId: string,
    id: string,
    snapshot: GrowthBookFeatureExperimentSnapshot,
  ): Promise<void> {
    await this.sql`
      INSERT INTO growthbook_experiment_snapshots (
        application_id, id, integration_connection_id, project_id, environment_id,
        feature_id, experiment_id, provider_revision, assignment_configuration_sha256,
        provider_response_digest, snapshot, observed_at
      ) VALUES (
        ${applicationId}, ${id}, ${snapshot.identity.integrationConnectionId},
        ${snapshot.identity.projectId}, ${snapshot.identity.environmentId},
        ${snapshot.identity.featureId}, ${snapshot.identity.experimentId},
        ${snapshot.identity.providerRevision},
        ${snapshot.identity.assignmentConfigurationSha256},
        ${snapshot.providerResponseDigest},
        ${this.sql.json(snapshot)}, ${snapshot.observedAt}
      )
    `;
  }

  async insertProposal(
    input: {
      applicationId: string;
      id: string;
      revision: number;
      requestId: string;
      requestSha256: string;
      idempotencyKey: string;
      integrationConnectionId: string;
      snapshotId: string;
      operation: GrowthBookExperimentMutation["operation"];
      status: "previewed" | "refused";
      previewDigest: string;
      previewEvidenceId: string;
      externalActionId: string | null;
      approvalId: string | null;
      decisionId: string | null;
      expectedProviderRevision: number;
      expectedAssignmentDigest: string;
      proposal: unknown;
      createdBy: string;
    },
    transaction?: Sql,
  ): Promise<void> {
    try {
      const insert = async (tx: Sql) => {
        await tx`
          INSERT INTO growthbook_experiment_proposals (
            application_id, id, revision, request_id, request_sha256, idempotency_key,
            integration_connection_id, snapshot_id, operation, status, preview_digest,
            preview_evidence_id, external_action_id, approval_id, decision_id,
            expected_provider_revision, expected_assignment_digest, proposal, created_by
          ) VALUES (
            ${input.applicationId}, ${input.id}, ${input.revision}, ${input.requestId},
            ${input.requestSha256}, ${input.idempotencyKey}, ${input.integrationConnectionId},
            ${input.snapshotId}, ${input.operation}, ${input.status}, ${input.previewDigest},
            ${input.previewEvidenceId}, ${input.externalActionId}, ${input.approvalId},
            ${input.decisionId}, ${input.expectedProviderRevision},
            ${input.expectedAssignmentDigest}, ${tx.json(input.proposal as never)},
            ${input.createdBy}
          )
        `;
        await tx`
          INSERT INTO growthbook_experiment_proposal_events (
            application_id, proposal_id, revision, sequence, kind, actor_id, detail
          ) VALUES (
            ${input.applicationId}, ${input.id}, ${input.revision}, 1, ${input.status},
            ${input.createdBy}, ${tx.json({ requestSha256: input.requestSha256 })}
          )
        `;
      };
      if (transaction) {
        await insert(transaction);
      } else {
        await this.sql.begin(async (tx) => insert(tx as unknown as Sql));
      }
    } catch (error) {
      const constraint = uniqueConstraint(error);
      if (constraint) {
        throw new GrowthBookProposalConflictError(conflictMessage(constraint));
      }
      throw error;
    }
  }

  async findByIdempotencyKey(
    applicationId: string,
    idempotencyKey: string,
  ): Promise<GrowthBookProposalRow | null> {
    const rows = await this.sql<
      Array<{
        id: string;
        revision: number;
        request_sha256: string;
        status: GrowthBookProposalRow["status"];
        preview_digest: string;
        preview_evidence_id: string;
        external_action_id: string | null;
        approval_id: string | null;
        snapshot_id: string;
        proposal: unknown;
      }>
    >`
      SELECT id, revision, request_sha256, status, preview_digest, preview_evidence_id,
             external_action_id, approval_id, snapshot_id, proposal
        FROM growthbook_experiment_proposals
       WHERE application_id = ${applicationId}
         AND idempotency_key = ${idempotencyKey}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      approvalId: row.approval_id,
      externalActionId: row.external_action_id,
      id: row.id,
      previewDigest: row.preview_digest,
      previewEvidenceId: row.preview_evidence_id,
      requestSha256: row.request_sha256,
      revision: row.revision,
      proposal: row.proposal,
      snapshotId: row.snapshot_id,
      status: row.status,
    };
  }

  async insertResult(input: {
    applicationId: string;
    id: string;
    proposalId: string;
    proposalRevision: number;
    externalActionId: string;
    outcome: "succeeded";
    providerResponseDigest: string;
    resultingEvidenceId: string | null;
    result: unknown;
  }): Promise<void> {
    await this.sql`
      INSERT INTO growthbook_experiment_action_results (
        application_id, id, proposal_id, proposal_revision, external_action_id,
        outcome, provider_response_digest, resulting_evidence_id, result
      ) VALUES (
        ${input.applicationId}, ${input.id}, ${input.proposalId}, ${input.proposalRevision},
        ${input.externalActionId}, ${input.outcome}, ${input.providerResponseDigest},
        ${input.resultingEvidenceId}, ${this.sql.json(input.result as never)}
      )
      ON CONFLICT (application_id, external_action_id) DO NOTHING
      -- This production caller writes only verified successful results.
    `;
  }
}

function conflictMessage(constraint: string): string {
  if (constraint === "growthbook_experiment_proposals_idempotency_unique") {
    return "GrowthBook proposal idempotency key already exists";
  }
  if (constraint === "growthbook_experiment_proposals_request_unique") {
    return "GrowthBook proposal request already exists";
  }
  return "GrowthBook proposal request or idempotency key already exists";
}

function uniqueConstraint(error: unknown): string | null {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    (error as { code?: string }).code !== "23505"
  ) {
    return null;
  }
  return "constraint_name" in error &&
    typeof (error as { constraint_name?: unknown }).constraint_name === "string"
    ? (error as { constraint_name: string }).constraint_name
    : "unknown";
}
