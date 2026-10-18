import { randomUUID } from "node:crypto";
import {
  MemoryRecallAssessmentRequestSchema,
  MemoryRecallAssessmentSchema,
  MemoryRecallBackendSchema,
  MemoryRecallQualitySummarySchema,
  type MemoryRecallAssessment,
  type MemoryRecallAssessmentRequest,
  type MemoryRecallBackend,
  type MemoryRecallQualitySummary,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";

export type MemoryRecallEvent = {
  id: string;
  companyId: string;
  applicationId: string;
  runId: string | null;
  requestId: string;
  requestSha256: string;
  querySha256: string;
  intent: string | null;
  backend: MemoryRecallBackend;
  candidateCount: number;
  returnedCount: number;
  staleCandidateCount: number;
  supersededCandidateCount: number;
  policyFilteredCandidateCount: number;
  returnedMemoryIds: readonly string[];
  observedAt: string;
};

export type MemoryRecallEventInput = {
  id: string;
  companyId: string;
  applicationId: string;
  runId: string | null;
  requestId: string;
  querySha256: string;
  intent: string | null;
  backend: MemoryRecallBackend;
  candidateIds: readonly string[];
  returnedMemoryIds: readonly string[];
  observedAt: string;
};

type EventRow = {
  id: string;
  company_id: string;
  application_id: string;
  run_id: string | null;
  request_id: string;
  request_sha256: string;
  query_sha256: string;
  intent: string | null;
  backend: MemoryRecallBackend;
  candidate_count: number;
  returned_count: number;
  stale_candidate_count: number;
  superseded_candidate_count: number;
  policy_filtered_candidate_count: number;
  returned_memory_ids: string[];
  observed_at: Date;
};

type CandidateRow = {
  id: string;
  company_id: string;
  application_id: string | null;
  invalidated_at: Date | null;
  valid_until: Date | null;
  superseded: boolean;
};

type AssessmentRow = {
  specification: unknown;
};

export class MemoryRecallRequestConflictError extends Error {
  override readonly name = "MemoryRecallRequestConflictError";
}

export class MemoryRecallAssessmentConflictError extends Error {
  override readonly name = "MemoryRecallAssessmentConflictError";
}

export class MemoryRecallQualityInvariantError extends Error {
  override readonly name = "MemoryRecallQualityInvariantError";
}

export class MemoryRecallEventNotFoundError extends Error {
  override readonly name = "MemoryRecallEventNotFoundError";
}

export interface MemoryRecallQualityStore {
  record(input: MemoryRecallEventInput): Promise<MemoryRecallEvent>;
  assess(
    applicationId: string,
    request: MemoryRecallAssessmentRequest,
    evaluatorId: string,
    createdAt: string,
  ): Promise<MemoryRecallAssessment>;
  summary(
    applicationId: string,
    windowDays?: number,
  ): Promise<MemoryRecallQualitySummary>;
}

export class PostgresMemoryRecallQualityStore implements MemoryRecallQualityStore {
  constructor(private readonly sql: Sql) {}

  async record(input: MemoryRecallEventInput): Promise<MemoryRecallEvent> {
    const backend = MemoryRecallBackendSchema.parse(input.backend);
    const candidateIds = unique(input.candidateIds, 100);
    const returnedMemoryIds = unique(input.returnedMemoryIds, 100);
    const candidateSet = new Set(candidateIds);
    if (returnedMemoryIds.some((id) => !candidateSet.has(id)))
      throw new MemoryRecallQualityInvariantError(
        "Returned memory must be a recall candidate",
      );
    const observedAt = new Date(input.observedAt);
    if (Number.isNaN(observedAt.getTime()))
      throw new MemoryRecallQualityInvariantError(
        "observedAt must be ISO time",
      );
    const requestSha256 = canonicalSha256({
      applicationId: input.applicationId,
      runId: input.runId,
      querySha256: input.querySha256,
      intent: input.intent,
      backend,
      candidateIds,
      returnedMemoryIds,
    });

    return this.sql.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.applicationId}:memory-recall:${input.requestId}`}, 0)
        )
      `;
      const prior = await transaction<EventRow[]>`
        SELECT * FROM memory_recall_events
        WHERE application_id = ${input.applicationId}
          AND request_id = ${input.requestId}
        FOR UPDATE
      `;
      if (prior[0]) {
        if (prior[0].request_sha256 !== requestSha256)
          throw new MemoryRecallRequestConflictError(
            "Memory-recall request ID reused with different input",
          );
        return mapEvent(prior[0]);
      }

      const rows =
        candidateIds.length === 0
          ? []
          : await transaction<CandidateRow[]>`
              SELECT
                memory.id::text,
                memory.company_id::text,
                memory.application_id::text,
                memory.invalidated_at,
                memory.valid_until,
                EXISTS (
                  SELECT 1 FROM memory_records newer
                  WHERE newer.supersedes_id = memory.id
                ) AS superseded
              FROM memory_records memory
              WHERE memory.id = ANY(${candidateIds}::uuid[])
            `;
      const byId = new Map(rows.map((row) => [row.id, row]));
      const returnedSet = new Set(returnedMemoryIds);
      let staleCandidateCount = 0;
      let supersededCandidateCount = 0;
      let policyFilteredCandidateCount = 0;
      for (const id of candidateIds) {
        const row = byId.get(id);
        const scoped =
          row?.company_id === input.companyId &&
          row.application_id === input.applicationId;
        const stale =
          row !== undefined &&
          (row.invalidated_at !== null ||
            (row.valid_until !== null && row.valid_until <= observedAt));
        if (returnedSet.has(id)) {
          if (!scoped || stale || row.superseded)
            throw new MemoryRecallQualityInvariantError(
              `Returned memory ${id} is not current in application`,
            );
          continue;
        }
        if (!scoped) policyFilteredCandidateCount += 1;
        else if (row.superseded) supersededCandidateCount += 1;
        else if (stale) staleCandidateCount += 1;
        else policyFilteredCandidateCount += 1;
      }

      const rowsInserted = await transaction<EventRow[]>`
        INSERT INTO memory_recall_events (
          application_id, id, company_id, run_id, request_id, request_sha256,
          query_sha256, intent, backend, candidate_count, returned_count,
          stale_candidate_count, superseded_candidate_count,
          policy_filtered_candidate_count, returned_memory_ids, observed_at
        ) VALUES (
          ${input.applicationId}, ${input.id}, ${input.companyId}, ${input.runId},
          ${input.requestId}, ${requestSha256}, ${input.querySha256},
          ${input.intent}, ${backend}, ${candidateIds.length},
          ${returnedMemoryIds.length}, ${staleCandidateCount},
          ${supersededCandidateCount}, ${policyFilteredCandidateCount},
          ${transaction.array([...returnedMemoryIds])}::uuid[],
          ${observedAt.toISOString()}
        )
        RETURNING *
      `;
      const inserted = rowsInserted[0];
      if (!inserted)
        throw new MemoryRecallQualityInvariantError(
          "Memory-recall event was not persisted",
        );
      return mapEvent(inserted);
    });
  }

  async assess(
    applicationId: string,
    raw: MemoryRecallAssessmentRequest,
    evaluatorId: string,
    createdAt: string,
  ): Promise<MemoryRecallAssessment> {
    const request = MemoryRecallAssessmentRequestSchema.parse(raw);
    const assessmentTime = new Date(createdAt);
    if (Number.isNaN(assessmentTime.getTime()))
      throw new MemoryRecallQualityInvariantError("createdAt must be ISO time");
    const normalizedCreatedAt = assessmentTime.toISOString();
    const normalized = {
      ...request,
      irrelevantMemoryIds: unique(request.irrelevantMemoryIds, 20),
      contradictions: request.contradictions
        .map((contradiction) => ({
          ...contradiction,
          evidenceIds: unique(contradiction.evidenceIds, 20),
        }))
        .sort((left, right) => left.memoryId.localeCompare(right.memoryId)),
    };
    const requestSha256 = canonicalSha256(normalized);

    return this.sql.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${applicationId}:memory-recall-assessment:${request.requestId}`}, 0)
        )
      `;
      const prior = await transaction<AssessmentRow[]>`
        SELECT specification
        FROM memory_recall_assessments
        WHERE application_id = ${applicationId}
          AND request_id = ${request.requestId}
        FOR UPDATE
      `;
      if (prior[0]) {
        const parsed = MemoryRecallAssessmentSchema.parse(
          prior[0].specification,
        );
        if (parsed.requestSha256 !== requestSha256)
          throw new MemoryRecallRequestConflictError(
            "Memory-recall assessment request ID reused with different input",
          );
        return parsed;
      }

      const events = await transaction<
        Array<{ returned_memory_ids: string[] }>
      >`
        SELECT returned_memory_ids
        FROM memory_recall_events
        WHERE application_id = ${applicationId}
          AND id = ${request.recallEventId}
        FOR UPDATE
      `;
      if (!events[0])
        throw new MemoryRecallEventNotFoundError(
          "Memory-recall event was not found in application",
        );
      const returnedIds = new Set(events[0].returned_memory_ids);
      const assessedIds = [
        ...normalized.irrelevantMemoryIds,
        ...normalized.contradictions.map((item) => item.memoryId),
      ];
      if (assessedIds.some((id) => !returnedIds.has(id)))
        throw new MemoryRecallQualityInvariantError(
          "Only returned memory can be assessed",
        );
      if (
        new Set(normalized.contradictions.map((item) => item.memoryId)).size !==
        normalized.contradictions.length
      )
        throw new MemoryRecallQualityInvariantError(
          "Contradictory memory IDs must be unique",
        );

      const evidenceIds = unique(
        normalized.contradictions.flatMap((item) => item.evidenceIds),
        400,
      );
      const evidence =
        evidenceIds.length === 0
          ? []
          : await transaction<Array<{ id: string }>>`
              SELECT id::text
              FROM evidence_records
              WHERE application_id = ${applicationId}
                AND id = ANY(${evidenceIds}::uuid[])
                AND (expires_at IS NULL OR expires_at > ${normalizedCreatedAt})
                AND sensitivity IN ('public', 'internal')
                AND (
                  source NOT LIKE 'customer_voice:%'
                  OR EXISTS (
                    SELECT 1 FROM customer_voice_items item
                    WHERE item.application_id = evidence_records.application_id
                      AND item.current_evidence_id = evidence_records.id
                      AND item.lifecycle = 'active'
                  )
                )
                AND (
                  source NOT LIKE 'social_listening:%'
                  OR EXISTS (
                    SELECT 1 FROM social_listening_mentions item
                    WHERE item.application_id = evidence_records.application_id
                      AND item.current_evidence_id = evidence_records.id
                      AND item.lifecycle = 'active'
                  )
                )
            `;
      const foundEvidence = new Set(evidence.map((row) => row.id));
      if (evidenceIds.some((id) => !foundEvidence.has(id)))
        throw new MemoryRecallQualityInvariantError(
          "Contradiction evidence is missing, expired, non-current, restricted, or outside application",
        );

      const assessment = MemoryRecallAssessmentSchema.parse({
        id: randomUUID(),
        applicationId,
        recallEventId: request.recallEventId,
        requestId: request.requestId,
        requestSha256,
        irrelevantMemoryIds: normalized.irrelevantMemoryIds,
        contradictions: normalized.contradictions,
        evaluatorId,
        createdAt: normalizedCreatedAt,
      });
      try {
        await transaction`
          INSERT INTO memory_recall_assessments (
            application_id, id, recall_event_id, request_id, request_sha256,
            irrelevant_memory_ids, contradictions, evaluator_id, created_at,
            specification
          ) VALUES (
            ${assessment.applicationId}, ${assessment.id},
            ${assessment.recallEventId}, ${assessment.requestId},
            ${assessment.requestSha256},
            ${transaction.array([...assessment.irrelevantMemoryIds])}::uuid[],
            ${transaction.json(assessment.contradictions)},
            ${assessment.evaluatorId}, ${assessment.createdAt},
            ${transaction.json(assessment)}
          )
        `;
      } catch (error) {
        if (isUniqueViolation(error))
          throw new MemoryRecallAssessmentConflictError(
            "Memory-recall event was already assessed",
          );
        throw error;
      }
      return assessment;
    });
  }

  async summary(
    applicationId: string,
    windowDays = 30,
  ): Promise<MemoryRecallQualitySummary> {
    const boundedDays = Math.min(Math.max(Math.trunc(windowDays), 1), 365);
    const rows = await this.sql<
      Array<{
        recall_count: number;
        candidate_count: number;
        returned_count: number;
        stale_count: number;
        superseded_count: number;
        policy_filtered_count: number;
        assessed_returned_count: number;
        irrelevant_count: number;
        contradictory_count: number;
      }>
    >`
      SELECT
        count(*)::integer AS recall_count,
        coalesce(sum(event.candidate_count), 0)::integer AS candidate_count,
        coalesce(sum(event.returned_count), 0)::integer AS returned_count,
        coalesce(sum(event.stale_candidate_count), 0)::integer AS stale_count,
        coalesce(sum(event.superseded_candidate_count), 0)::integer AS superseded_count,
        coalesce(sum(event.policy_filtered_candidate_count), 0)::integer AS policy_filtered_count,
        coalesce(sum(event.returned_count) FILTER (WHERE assessment.id IS NOT NULL), 0)::integer AS assessed_returned_count,
        coalesce(sum(cardinality(assessment.irrelevant_memory_ids)), 0)::integer AS irrelevant_count,
        coalesce(sum(jsonb_array_length(assessment.contradictions)), 0)::integer AS contradictory_count
      FROM memory_recall_events event
      LEFT JOIN memory_recall_assessments assessment
        ON assessment.application_id = event.application_id
       AND assessment.recall_event_id = event.id
      WHERE event.application_id = ${applicationId}
        AND event.observed_at >= clock_timestamp() - make_interval(days => ${boundedDays})
    `;
    const row = rows[0];
    if (!row)
      throw new MemoryRecallQualityInvariantError(
        "Memory-recall quality summary was not returned",
      );
    return MemoryRecallQualitySummarySchema.parse({
      windowDays: boundedDays,
      recallCount: row.recall_count,
      candidateCount: row.candidate_count,
      returnedCount: row.returned_count,
      staleCandidateCount: row.stale_count,
      supersededCandidateCount: row.superseded_count,
      policyFilteredCandidateCount: row.policy_filtered_count,
      assessedReturnedCount: row.assessed_returned_count,
      irrelevantReturnedCount: row.irrelevant_count,
      contradictoryReturnedCount: row.contradictory_count,
      staleCandidateRate: rate(row.stale_count, row.candidate_count),
      supersededCandidateRate: rate(row.superseded_count, row.candidate_count),
      policyFilteredCandidateRate: rate(
        row.policy_filtered_count,
        row.candidate_count,
      ),
      assessmentCoverageRate: rate(
        row.assessed_returned_count,
        row.returned_count,
      ),
      irrelevantReturnedRate: rate(
        row.irrelevant_count,
        row.assessed_returned_count,
      ),
      contradictoryReturnedRate: rate(
        row.contradictory_count,
        row.assessed_returned_count,
      ),
    });
  }
}

function mapEvent(row: EventRow): MemoryRecallEvent {
  return {
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    runId: row.run_id,
    requestId: row.request_id,
    requestSha256: row.request_sha256,
    querySha256: row.query_sha256,
    intent: row.intent,
    backend: row.backend,
    candidateCount: row.candidate_count,
    returnedCount: row.returned_count,
    staleCandidateCount: row.stale_candidate_count,
    supersededCandidateCount: row.superseded_candidate_count,
    policyFilteredCandidateCount: row.policy_filtered_candidate_count,
    returnedMemoryIds: row.returned_memory_ids,
    observedAt: row.observed_at.toISOString(),
  };
}

function unique(values: readonly string[], limit: number): string[] {
  const result = [...new Set(values)];
  if (result.length > limit)
    throw new MemoryRecallQualityInvariantError(
      `Memory-recall list exceeds ${String(limit)} items`,
    );
  return result.sort();
}

function rate(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}
