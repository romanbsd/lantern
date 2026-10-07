import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { z } from "zod";
import {
  ExternalActionAdmissionInputSchema,
  ExternalActionAdmissionSchema,
  mastodonPublicationCapability,
  mastodonAutonomyActionType,
  mastodonAutonomyProfile,
  type ExternalActionAdmissionInput,
  type ExternalActionAdmission,
} from "@lantern/contracts";
import {
  mastodonAutonomyRequest,
  deriveMastodonAutonomyProfile,
  ExternalActionAutonomyIntegrityError,
  hydrateEvidence,
  addEvidenceDiagnostic,
  evaluateCapabilityAutonomy,
  mastodonConnectionAuthorized,
} from "@lantern/core";
import { readExternalAction } from "./external-action-store.js";
import {
  readSocialExportRevision,
  SocialExportNotFoundError,
} from "./social-export-store.js";
import {
  readCapabilityAutonomyContext,
  lockTuple,
  CapabilityAutonomyNotFoundError,
} from "./capability-autonomy-store.js";

/** Only fresh returned receipts may cross the write boundary. Replay is diagnostic. */
export class PostgresExternalActionAdmissionStore {
  constructor(private readonly sql: Sql) {}
  async admit(
    raw: ExternalActionAdmissionInput,
  ): Promise<{ admission: ExternalActionAdmission; replayed: boolean }> {
    const input = ExternalActionAdmissionInputSchema.parse(raw);
    return this.sql.begin(async (tx) => {
      // Match the existing policy/kill writers. Acquire these before row locks.
      await lockTuple(
        tx,
        input.applicationId,
        mastodonPublicationCapability,
        mastodonAutonomyActionType,
      );
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.applicationId}:capability-autonomy-kill:${mastodonPublicationCapability}`}, 0))`;
      const [stop] = await tx<
        { stopped: boolean }[]
      >`SELECT stopped FROM platform_emergency_stop WHERE singleton FOR SHARE`;
      const [app] = await tx<
        { status: string }[]
      >`SELECT status FROM applications WHERE id = ${input.applicationId} FOR SHARE`;
      const [controls] = await tx<
        { publishing_enabled: boolean }[]
      >`SELECT publishing_enabled FROM application_controls WHERE application_id = ${input.applicationId} FOR SHARE`;
      const [state] = await tx<
        {
          status: string;
          execution_lease_id: string | null;
          execution_attempt_count: number;
          approved_request_sha256: string | null;
        }[]
      >`
        SELECT status, execution_lease_id, execution_attempt_count, approved_request_sha256
        FROM external_actions WHERE application_id = ${input.applicationId} AND id = ${input.actionId} FOR UPDATE`;
      const action = await readExternalAction(
        tx,
        input.applicationId,
        input.actionId,
      );
      if (!action || !state)
        throw new CapabilityAutonomyNotFoundError(
          "External action was not found",
        );
      const request = mastodonAutonomyRequest(
        input.applicationId,
        action,
        input.expectedRequestSha256,
      );
      const [connection] = await tx<
        {
          companyId: string;
          applicationId: string | null;
          scope: string;
          provider: string;
          enabled: boolean;
          healthStatus: string;
          manifestRevision: string;
          accountIdentity: string;
          secretRef: string | null;
          capabilities: unknown;
          grantedScopes: unknown;
        }[]
      >`
        SELECT company_id::text AS "companyId",application_id::text AS "applicationId",scope,provider,enabled,health_status AS "healthStatus",
          manifest_revision AS "manifestRevision",account_identity AS "accountIdentity",secret_ref AS "secretRef",capabilities,granted_scopes AS "grantedScopes"
        FROM integration_connections WHERE application_id=${input.applicationId} AND company_id=${action.companyId} AND id=${request.connectionId} FOR SHARE`;
      const [prior] = await tx<
        { record: unknown }[]
      >`SELECT record FROM external_action_admissions
        WHERE application_id = ${input.applicationId} AND action_id = ${input.actionId}
          AND lease_id = ${input.leaseId} AND dispatch_sequence = ${input.dispatchSequence}`;
      if (prior)
        return {
          admission: ExternalActionAdmissionSchema.parse(prior.record),
          replayed: true,
        };
      const [firstDispatch] =
        input.dispatchSequence === 2
          ? await tx<{ admitted: boolean; attempt: number }[]>`
        SELECT admitted, (record->>'attempt')::integer AS attempt FROM external_action_admissions
        WHERE application_id=${input.applicationId} AND action_id=${action.id} AND lease_id=${input.leaseId} AND dispatch_sequence=1`
          : [];
      const saved = await readSocialExportRevision(
        tx,
        input.applicationId,
        request.packageId,
        request.revision.revision,
      ).catch((error: unknown) => {
        if (
          error instanceof SocialExportNotFoundError ||
          error instanceof z.ZodError
        )
          throw new ExternalActionAutonomyIntegrityError(
            "Pinned canonical export revision is missing or invalid",
            { cause: error },
          );
        throw error;
      });
      const { revision, proposal: descriptor } = deriveMastodonAutonomyProfile(
        input.applicationId,
        action,
        input.expectedRequestSha256,
        saved,
      );
      const [approval] = action.approvalId
        ? await tx`SELECT id FROM external_action_approvals
        WHERE application_id = ${input.applicationId} AND id = ${action.approvalId}
          AND external_action_id = ${action.id} AND status = 'approved'
          AND request_sha256 = ${action.requestSha256} FOR SHARE`
        : [];
      // Clock after lock waits; never use the proposal's caller-authored time.
      const [clock] = await tx<
        { now: Date; lease_fresh: boolean }[]
      >`SELECT clock_timestamp() AS now,
        coalesce(execution_lease_expires_at > clock_timestamp(), false) AS lease_fresh
        FROM external_actions WHERE application_id = ${input.applicationId} AND id = ${action.id}`;
      if (!clock) throw new Error("Admission clock unavailable");
      const asOf = clock.now.toISOString();
      const context = await readCapabilityAutonomyContext(
        tx,
        input.applicationId,
        descriptor.capability,
        descriptor.actionType,
        { asOf, evidenceIds: descriptor.evidence.map((r) => r.id) },
      );
      if (!context) throw new Error("Admission application unavailable");
      const { proposal, snapshot } = hydrateEvidence(
        input.applicationId,
        descriptor,
        context,
        asOf,
      );
      const guards = {
        publishingEnabled: controls?.publishing_enabled ?? false,
        connectionAuthorized: mastodonConnectionAuthorized(
          input.applicationId,
          action.companyId,
          request.accountIdentity,
          connection,
          input.verifiedSecretRef,
        ),
        applicationActive: app?.status === "active",
        actionExecuting: state.status === "executing",
        leaseCurrent:
          state.execution_lease_id === input.leaseId &&
          state.execution_attempt_count === input.attempt,
        leaseFresh: clock.lease_fresh,
        approvalBound:
          Boolean(approval) &&
          state.approved_request_sha256 === action.requestSha256,
        dispatchSequenceValid:
          input.dispatchSequence === 1 ||
          (firstDispatch?.admitted === true &&
            firstDispatch.attempt === input.attempt),
      };
      const evaluation = evaluateCapabilityAutonomy({
        applicationId: input.applicationId,
        proposal,
        activeRevisions: context.activeRevisions,
        capabilityKilled: context.capabilityKilled,
        applicationControls: {
          externalActionsEnabled:
            context.externalActionsEnabled && guards.applicationActive,
        },
        platformEmergencyStop: stop?.stopped ?? true,
        rollingSpendSnapshot: context.rollingSpendSnapshots?.find(
          (s) => s.policyRevisionId === context.activeRevisions[0]?.id,
        ),
      });
      addEvidenceDiagnostic(evaluation, snapshot);
      if (!Object.values(guards).every(Boolean)) {
        evaluation.disposition = "deny";
        evaluation.reasons = [
          ...evaluation.reasons.filter((r) => r !== "within_policy"),
          "external_action_guard_failed",
        ];
      }
      const admission = ExternalActionAdmissionSchema.parse({
        id: randomUUID(),
        applicationId: input.applicationId,
        companyId: action.companyId,
        actionId: action.id,
        leaseId: input.leaseId,
        attempt: input.attempt,
        dispatchSequence: input.dispatchSequence,
        requestSha256: action.requestSha256,
        profile: mastodonAutonomyProfile,
        package: {
          id: revision.packageId,
          revision: revision.revision,
          sha256: revision.sha256,
        },
        proposal,
        evaluation,
        evidenceSnapshot: snapshot,
        guards,
        admitted: evaluation.disposition !== "deny",
        evaluatedAt: asOf,
      });
      await tx`INSERT INTO external_action_admissions (application_id,id,action_id,lease_id,dispatch_sequence,request_sha256,policy_revision_id,admitted,record,evaluated_at)
        VALUES (${input.applicationId},${admission.id},${action.id},${input.leaseId},${input.dispatchSequence},${action.requestSha256},${evaluation.policyRevisionId},${admission.admitted},${tx.json(admission)},${asOf})`;
      return { admission, replayed: false };
    });
  }
}
