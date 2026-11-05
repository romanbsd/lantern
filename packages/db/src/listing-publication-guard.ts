import type { Sql } from "postgres";
import type { ExternalAction } from "@lantern/company-model";
import { googlePlayListingPublicationCapability } from "@lantern/contracts";

/** Bound experiments hold their exact listing target until readout or retirement. */
function listingMeasurementWindowAllowed(sql: Sql) {
  return sql`NOT EXISTS (
      SELECT 1 FROM experiments experiment
      CROSS JOIN LATERAL (VALUES
        (experiment.specification->'storeConversionPlan', experiment.specification->'storeConversionReadout'),
        (experiment.specification->'listingIntentPlan', experiment.specification->'listingIntentReadout')
      ) measurement(plan, readout)
      WHERE experiment.application_id = ea.application_id
        AND experiment.status <> 'retired'
        AND jsonb_typeof(measurement.plan->'binding') = 'object'
        AND COALESCE(measurement.readout->>'status', '') <> 'completed'
        AND COALESCE(measurement.plan #>> '{publicationTarget,externalAppId}',
                     measurement.plan #>> '{binding,publicationTarget,externalAppId}',
                     ea.request->>'packageName') = ea.request->>'packageName'
        AND NOT (
          COALESCE(measurement.plan #>> '{publicationTarget,proposalId}',
                   measurement.plan #>> '{binding,publicationTarget,proposalId}', '') = ea.request #>> '{proposal,id}'
          AND COALESCE(measurement.plan #>> '{publicationTarget,targetContentSha256}',
                       measurement.plan #>> '{binding,publicationTarget,targetContentSha256}', '') = ea.request #>> '{proposal,targetContentSha256}'
        )
    )`;
}

/** Shared predicate for approval and atomic dispatch. `ea` is the scoped action. */
export function listingPublicationAllowed(sql: Sql, dispatch = false) {
  return sql`(
    ${listingMeasurementWindowAllowed(sql)}
    AND NOT EXISTS (
      SELECT 1 FROM evidence_records decision
      WHERE decision.application_id = ea.application_id
        AND decision.source = 'growth-mission.prospective-listing-intent.v1'
        AND decision.content->>'listingProposalId' = ea.request #>> '{proposal,id}'
        AND NOT EXISTS (
          SELECT 1 FROM experiments experiment
          WHERE experiment.application_id = ea.application_id
            AND experiment.id::text = decision.content->>'experimentId'
            AND experiment.status <> 'retired'
            AND experiment.specification #>> '{listingIntentPlan,publicationTarget,proposalId}' = ea.request #>> '{proposal,id}'
            AND experiment.specification #>> '{listingIntentPlan,publicationTarget,targetContentSha256}' = ea.request #>> '{proposal,targetContentSha256}'
            AND experiment.specification #>> '{listingIntentPlan,packageName}' = ea.request->>'packageName'
            AND jsonb_typeof(experiment.specification #> '{listingIntentPlan,binding}') = 'object'
            AND (NOT ${dispatch} OR EXISTS (
              SELECT 1 FROM external_action_approvals approval
              WHERE approval.application_id = ea.application_id
                AND approval.external_action_id = ea.id
                AND approval.status = 'approved'
                AND approval.request_sha256 = ea.request_sha256
                AND approval.resolved_at > (experiment.specification #>> '{listingIntentPlan,binding,boundAt}')::timestamptz
            ))
        )
    )
  )`;
}

/** Same lock is held by intent preparation/binding; no launch authority is inferred. */
export async function listingPublicationAdmission(
  sql: Sql,
  action: ExternalAction,
): Promise<boolean> {
  if (action.capability !== googlePlayListingPublicationCapability) return true;
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${action.applicationId.toLowerCase()}:listing-measurement`}, 0))`;
  const [result] = await sql<Array<{ allowed: boolean }>>`
    SELECT ${listingPublicationAllowed(sql)} AS allowed
    FROM (SELECT ${action.applicationId}::uuid AS application_id,
                 ${sql.json(action.request)}::jsonb AS request,
                 ${action.id}::uuid AS id, ${action.requestSha256} AS request_sha256) ea
  `;
  return result?.allowed === true;
}

/** Called under the shared measurement lock before freezing either measurement binding. */
export async function listingBindingAllowed(
  sql: Sql,
  applicationId: string,
  packageName: string,
  proposalId: string,
  targetContentSha256: string,
): Promise<boolean> {
  const [other] = await sql<Array<{ id: string }>>`
    SELECT id::text FROM external_actions WHERE application_id=${applicationId}
      AND action_type=${googlePlayListingPublicationCapability}
      AND request->>'packageName'=${packageName}
      AND (request #>> '{proposal,id}') IS DISTINCT FROM ${proposalId}
      AND status IN ('approved','executing','reconciling') LIMIT 1
  `;
  if (other) return false;
  const [window] = await sql<Array<{ allowed: boolean }>>`
    SELECT ${listingMeasurementWindowAllowed(sql)} AS allowed
    FROM (SELECT ${applicationId}::uuid AS application_id,
      ${sql.json({ packageName, proposal: { id: proposalId, targetContentSha256 } })}::jsonb AS request) ea
  `;
  return window?.allowed === true;
}
