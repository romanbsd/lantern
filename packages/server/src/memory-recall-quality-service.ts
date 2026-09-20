import { randomUUID } from "node:crypto";
import type {
  MemoryRecallAssessment,
  MemoryRecallAssessmentRequest,
} from "@lantern/contracts";
import type { MemoryRecallQualityStore } from "@lantern/db";
import type { MemoryRecallDiagnostics } from "@lantern/memory";
import { canonicalSha256 } from "@lantern/core";
import type { LanternLogger } from "@lantern/observability";

export class MemoryRecallQualityService {
  constructor(
    private readonly store: MemoryRecallQualityStore,
    private readonly logger?: LanternLogger,
  ) {}

  async record(input: {
    companyId: string;
    applicationId: string;
    runId: string;
    requestId: string;
    query: unknown;
    intent: string | null;
    diagnostics: MemoryRecallDiagnostics;
    returnedMemoryIds: readonly string[];
    observedAt: string;
  }) {
    const event = await this.store.record({
      id: randomUUID(),
      companyId: input.companyId,
      applicationId: input.applicationId,
      runId: input.runId,
      requestId: input.requestId,
      querySha256: canonicalSha256(input.query),
      intent: input.intent,
      backend: input.diagnostics.backend,
      candidateIds: input.diagnostics.candidateIds,
      returnedMemoryIds: input.returnedMemoryIds,
      observedAt: input.observedAt,
    });
    this.logger?.info(
      {
        eventType: "memory.recall.quality_recorded",
        applicationId: event.applicationId,
        runId: event.runId,
        recallEventId: event.id,
        backend: event.backend,
        candidateCount: event.candidateCount,
        returnedCount: event.returnedCount,
      },
      "Recorded memory-recall quality event",
    );
    return event;
  }

  async assess(input: {
    applicationId: string;
    evaluatorId: string;
    request: MemoryRecallAssessmentRequest;
    createdAt: string;
  }): Promise<MemoryRecallAssessment> {
    const assessment = await this.store.assess(
      input.applicationId,
      input.request,
      input.evaluatorId,
      input.createdAt,
    );
    this.logger?.info(
      {
        eventType: "memory.recall.quality_assessed",
        applicationId: assessment.applicationId,
        recallEventId: assessment.recallEventId,
        assessmentId: assessment.id,
        evaluatorId: assessment.evaluatorId,
        irrelevantCount: assessment.irrelevantMemoryIds.length,
        contradictionCount: assessment.contradictions.length,
      },
      "Recorded memory-recall quality assessment",
    );
    return assessment;
  }
}
