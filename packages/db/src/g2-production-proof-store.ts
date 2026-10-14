import type { Sql } from "postgres";
import {
  eveFleetServiceName,
  MARKETING_EVE_FLEET_ROLES,
  PayloadDeliveryObservationSchema,
} from "@lantern/contracts";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const marketingRoles = new Set<string>(MARKETING_EVE_FLEET_ROLES);

export type G2ProductionProofReferences = {
  applicationId: string;
  startedAt: string;
  eveRunId: string;
  restartRunId: string;
  restartAuditEventId: string;
  restartAgentKey: string;
  publishActionId: string;
  compensationActionId: string;
  collectorRunId: string;
};
export type G2ProductionProofCheck = {
  key:
    | "credentialed_eve_turn"
    | "runwisp_mid_turn_restart"
    | "payload_publish_compensation"
    | "live_measurement_collection";
  passed: boolean;
  summary: string;
  references: readonly string[];
};
export type G2ProductionProofReport = {
  gate: "G2-S00";
  applicationId: string;
  startedAt: string;
  verifiedAt: string;
  passed: boolean;
  checks: readonly G2ProductionProofCheck[];
  limitation: string;
};

type EveRow = {
  role: string;
  run_status: string;
  binding_status: string;
  session_id: string | null;
  turn_id: string | null;
  cost_micros: string;
  settled_cost_recorded: boolean;
  evidence_recorded: boolean;
};
type RestartRow = {
  run_status: string;
  agent_id: string;
  audit_key: string | null;
  occurred_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  binding_updated_at: Date;
};
type PublicationRow = {
  publish_status: string;
  compensation_status: string;
  publish_approved_exactly: boolean;
  compensation_approved_exactly: boolean;
  publish_operation: string;
  publish_result_status: string;
  compensation_operation: string;
  compensation_result_status: string;
  compensation_target_id: string | null;
  same_draft: boolean;
  same_provider_document: boolean;
  publish_evidence_present: boolean;
  compensation_evidence_present: boolean;
  publish_occurred_at: Date;
  compensation_occurred_at: Date;
  publish_canonical_url: string;
  publish_document_id: string;
  publish_evidence_content: unknown;
  compensation_evidence_content: unknown;
};
type MeasurementRow = {
  capability: string;
  run_status: string;
  artifact_count: string;
  observation_count: string;
  healthy_cursor_count: string;
};

export class PostgresG2ProductionProofStore {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async verify(
    raw: G2ProductionProofReferences,
  ): Promise<G2ProductionProofReport> {
    const input = validateReferences(raw);
    const startedAt = new Date(input.startedAt);
    const [eve, restart, publication, measurement] = await Promise.all([
      this.eveProof(input),
      this.restartProof(input),
      this.publicationProof(input),
      this.measurementProof(input),
    ]);
    const checks = [
      assessEve(eve[0], input),
      assessRestart(restart[0], input, startedAt),
      assessPublication(publication[0], input, startedAt),
      assessMeasurement(measurement[0], input),
    ];
    return {
      gate: "G2-S00",
      applicationId: input.applicationId,
      startedAt: startedAt.toISOString(),
      verifiedAt: this.now().toISOString(),
      passed: checks.every((check) => check.passed),
      checks,
      limitation:
        "This verifies Lantern PostgreSQL lineage for operator-supplied live references. Retain provider and VPS command output separately; database fixtures are not live proof.",
    };
  }

  private eveProof(input: G2ProductionProofReferences): Promise<EveRow[]> {
    return this.sql<EveRow[]>`
      SELECT run.role, run.status::text AS run_status, binding.status AS binding_status,
             binding.session_id, binding.turn_id, binding.cost_micros::text,
             EXISTS (SELECT 1 FROM budget_reservations reservation WHERE reservation.application_id = run.application_id AND reservation.agent_run_id = run.id AND reservation.status = 'settled' AND reservation.actual_cost_micros IS NOT NULL) AS settled_cost_recorded,
             EXISTS (SELECT 1 FROM evidence_records evidence WHERE evidence.application_id = run.application_id AND evidence.causation_id = run.id) AS evidence_recorded
        FROM agent_runs run JOIN eve_run_bindings binding ON binding.application_id = run.application_id AND binding.run_id = run.id
       WHERE run.application_id = ${input.applicationId} AND run.id = ${input.eveRunId} AND run.created_at >= ${input.startedAt} LIMIT 1`;
  }
  private restartProof(
    input: G2ProductionProofReferences,
  ): Promise<RestartRow[]> {
    return this.sql<RestartRow[]>`
      SELECT run.status::text AS run_status, binding.agent_id, audit.metadata->>'key' AS audit_key,
             audit.occurred_at, run.started_at, run.completed_at, binding.updated_at AS binding_updated_at
        FROM agent_runs run JOIN eve_run_bindings binding ON binding.application_id = run.application_id AND binding.run_id = run.id
        JOIN audit_events audit ON audit.id = ${input.restartAuditEventId} AND audit.event_type = 'agent.runtime.restarted'
          AND (audit.company_id IS NULL OR audit.company_id = run.company_id)
          AND (audit.application_id IS NULL OR audit.application_id = run.application_id)
          AND (audit.run_id IS NULL OR audit.run_id = run.id)
          AND audit.metadata->>'serviceName' = ${eveFleetServiceName(input.restartAgentKey)}
       WHERE run.application_id = ${input.applicationId} AND run.id = ${input.restartRunId} AND run.created_at >= ${input.startedAt} LIMIT 1`;
  }
  private publicationProof(
    input: G2ProductionProofReferences,
  ): Promise<PublicationRow[]> {
    return this.sql<PublicationRow[]>`
      SELECT publish_action.status AS publish_status, compensation_action.status AS compensation_status,
             publish_action.approved_request_sha256 = publish_action.request_sha256 AS publish_approved_exactly,
             compensation_action.approved_request_sha256 = compensation_action.request_sha256 AS compensation_approved_exactly,
             publish_event.operation AS publish_operation, publish_event.status AS publish_result_status,
             compensation_event.operation AS compensation_operation, compensation_event.status AS compensation_result_status,
             compensation_event.compensates_action_id::text AS compensation_target_id,
             publish_event.draft_id = compensation_event.draft_id AS same_draft,
             publish_event.provider_document_id = compensation_event.provider_document_id
               AND publish_event.canonical_url = compensation_event.canonical_url
               AND publish_event.canonical_url = publish_action.request->>'canonicalUrl'
               AND publish_event.canonical_url = compensation_action.request->>'canonicalUrl' AS same_provider_document,
             publish_evidence.id IS NOT NULL AS publish_evidence_present, compensation_evidence.id IS NOT NULL AS compensation_evidence_present,
             publish_event.occurred_at AS publish_occurred_at, compensation_event.occurred_at AS compensation_occurred_at,
             publish_event.canonical_url AS publish_canonical_url, publish_event.provider_document_id AS publish_document_id,
             publish_evidence.content AS publish_evidence_content, compensation_evidence.content AS compensation_evidence_content
        FROM external_actions publish_action
        JOIN payload_publication_events publish_event ON publish_event.application_id = publish_action.application_id AND publish_event.action_id = publish_action.id
        JOIN evidence_records publish_evidence ON publish_evidence.application_id = publish_event.application_id AND publish_evidence.id = publish_event.evidence_id
        JOIN external_actions compensation_action ON compensation_action.application_id = publish_action.application_id AND compensation_action.id = ${input.compensationActionId}
        JOIN payload_publication_events compensation_event ON compensation_event.application_id = compensation_action.application_id AND compensation_event.action_id = compensation_action.id
        JOIN evidence_records compensation_evidence ON compensation_evidence.application_id = compensation_event.application_id AND compensation_evidence.id = compensation_event.evidence_id
       WHERE publish_action.application_id = ${input.applicationId} AND publish_action.id = ${input.publishActionId}
         AND publish_action.action_type = 'payload_content_publication' AND compensation_action.action_type = 'payload_content_publication'
         AND publish_action.created_at >= ${input.startedAt} AND compensation_action.created_at >= ${input.startedAt} LIMIT 1`;
  }
  private measurementProof(
    input: G2ProductionProofReferences,
  ): Promise<MeasurementRow[]> {
    return this.sql<MeasurementRow[]>`
      SELECT run.capability, run.status::text AS run_status, count(DISTINCT artifact.id)::text AS artifact_count,
             count(DISTINCT observation.id)::text AS observation_count,
             count(DISTINCT cursor.id) FILTER (WHERE cursor.status = 'healthy' AND cursor.last_success_at >= ${input.startedAt})::text AS healthy_cursor_count
        FROM agent_runs run
        LEFT JOIN raw_artifacts artifact ON artifact.application_id = run.application_id AND artifact.causation_id = run.id
        LEFT JOIN metric_observations observation ON observation.application_id = run.application_id AND observation.causation_id = run.id
        LEFT JOIN collection_cursors cursor ON cursor.application_id = run.application_id AND cursor.causation_id = run.id
       WHERE run.application_id = ${input.applicationId} AND run.id = ${input.collectorRunId} AND run.created_at >= ${input.startedAt}
       GROUP BY run.id, run.capability, run.status LIMIT 1`;
  }
}

function validateReferences(
  input: G2ProductionProofReferences,
): G2ProductionProofReferences {
  for (const field of [
    "applicationId",
    "eveRunId",
    "restartRunId",
    "restartAuditEventId",
    "publishActionId",
    "compensationActionId",
    "collectorRunId",
  ] as const) {
    if (!uuidPattern.test(input[field]))
      throw new Error(`${field} must be a UUID`);
  }
  if (Number.isNaN(new Date(input.startedAt).getTime()))
    throw new Error("startedAt must be an ISO timestamp");
  if (!marketingRoles.has(input.restartAgentKey))
    throw new Error("restartAgentKey must be a known Eve marketing role");
  return input;
}

function assessEve(
  row: EveRow | undefined,
  input: G2ProductionProofReferences,
): G2ProductionProofCheck {
  const passed = Boolean(
    row &&
    marketingRoles.has(row.role) &&
    row.run_status === "completed" &&
    row.binding_status === "completed" &&
    row.session_id &&
    row.turn_id &&
    Number(row.cost_micros) >= 0 &&
    row.settled_cost_recorded &&
    row.evidence_recorded,
  );
  return {
    key: "credentialed_eve_turn",
    passed,
    summary: passed
      ? "Completed Eve marketing turn has provider identity, settled cost, and run-linked evidence."
      : "Missing a completed Eve marketing turn with provider identity, settled cost, and run-linked evidence.",
    references: [input.eveRunId],
  };
}
function assessRestart(
  row: RestartRow | undefined,
  input: G2ProductionProofReferences,
  startedAt: Date,
): G2ProductionProofCheck {
  const occurred = row?.occurred_at.getTime() ?? Number.NaN;
  const passed =
    row?.run_status === "completed" &&
    row.agent_id === input.restartAgentKey &&
    row.audit_key === input.restartAgentKey &&
    occurred >= startedAt.getTime() &&
    occurred >= (row.started_at?.getTime() ?? Number.NaN) &&
    occurred <= (row.completed_at?.getTime() ?? Number.NaN) &&
    row.binding_updated_at.getTime() >= occurred;
  return {
    key: "runwisp_mid_turn_restart",
    passed,
    summary: passed
      ? "RunWisp restart occurred during the same Eve run, which later completed."
      : "Restart event is absent, outside the run window, for another role, or the same run did not recover.",
    references: [input.restartRunId, input.restartAuditEventId],
  };
}
function assessPublication(
  row: PublicationRow | undefined,
  input: G2ProductionProofReferences,
  startedAt: Date,
): G2ProductionProofCheck {
  const passed =
    row?.publish_status === "succeeded" &&
    row.compensation_status === "succeeded" &&
    row.publish_approved_exactly &&
    row.compensation_approved_exactly &&
    row.publish_operation === "publish" &&
    row.publish_result_status === "published" &&
    row.compensation_operation === "unpublish" &&
    row.compensation_result_status === "draft" &&
    row.compensation_target_id === input.publishActionId &&
    row.same_draft &&
    row.same_provider_document &&
    row.publish_evidence_present &&
    row.compensation_evidence_present &&
    deliveryProven(row, startedAt) &&
    row.publish_occurred_at.getTime() >= startedAt.getTime() &&
    row.compensation_occurred_at.getTime() >= row.publish_occurred_at.getTime();
  return {
    key: "payload_publish_compensation",
    passed,
    summary: passed
      ? "Exact-approved publish and compensating unpublish have ordered, identity-bound public-delivery evidence."
      : "Publish/compensation lineage, approval, ordering, or identity-bound public-delivery evidence is incomplete.",
    references: [input.publishActionId, input.compensationActionId],
  };
}
function deliveryProven(row: PublicationRow, startedAt: Date): boolean {
  const observations = [
    [row.publish_evidence_content, "publish", "published"],
    [row.compensation_evidence_content, "unpublish", "draft"],
  ] as const;
  const times: number[] = [];
  for (const [content, operation, status] of observations) {
    if (!content || typeof content !== "object" || Array.isArray(content))
      return false;
    const evidence = content as Record<string, unknown>;
    if (
      evidence.kind !== "payload_publication_observation" ||
      evidence.provider !== "payload" ||
      evidence.operation !== operation ||
      evidence.status !== status ||
      evidence.providerDocumentId !== row.publish_document_id ||
      evidence.canonicalUrl !== row.publish_canonical_url
    )
      return false;
    const result = PayloadDeliveryObservationSchema.safeParse(
      evidence.delivery,
    );
    if (!result.success) return false;
    const delivery = result.data;
    const time = new Date(delivery.observedAt).getTime();
    const eventTime =
      operation === "publish"
        ? row.publish_occurred_at.getTime()
        : row.compensation_occurred_at.getTime();
    if (time < startedAt.getTime() || time > eventTime) return false;
    if (operation === "publish") {
      if (
        delivery.httpStatus < 200 ||
        delivery.httpStatus >= 300 ||
        !delivery.indexable ||
        delivery.contentType?.split(";")[0]?.trim().toLowerCase() !==
          "text/html" ||
        (delivery.canonicalUrl !== null &&
          delivery.canonicalUrl !== row.publish_canonical_url) ||
        delivery.robots
          ?.toLowerCase()
          .split(/[\s,]+/)
          .includes("noindex")
      )
        return false;
    } else if (![404, 410].includes(delivery.httpStatus) || delivery.indexable)
      return false;
    times.push(time);
  }
  const [publishTime, compensationTime] = times;
  return (
    publishTime !== undefined &&
    compensationTime !== undefined &&
    compensationTime >= row.publish_occurred_at.getTime() &&
    compensationTime >= publishTime
  );
}
function assessMeasurement(
  row: MeasurementRow | undefined,
  input: G2ProductionProofReferences,
): G2ProductionProofCheck {
  const passed =
    row?.run_status === "completed" &&
    ["measurement.collect.ga4", "measurement.collect.search_console"].includes(
      row.capability,
    ) &&
    Number(row.artifact_count) > 0 &&
    Number(row.healthy_cursor_count) > 0;
  return {
    key: "live_measurement_collection",
    passed,
    summary: passed
      ? `Completed ${row.capability} stored a raw artifact and healthy cursor (${row.observation_count} observations; zero is valid no_data).`
      : "Collector run is incomplete or lacks its run-linked raw artifact and healthy cursor.",
    references: [input.collectorRunId],
  };
}
