import type { MemoryRecord } from "@lantern/company-model";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import type {
  CompanyMemory,
  DerivedMemoryBackend,
  MemoryLinkRequest,
  MemoryRecallQuery,
  MeasuredMemoryRecall,
  RecalledMemory,
} from "./types.js";
import type { PostgresCompanyMemory } from "./postgres-memory.js";

/** Mnemon ranks candidates; PostgreSQL remains the authorization and fact boundary. */
export class RankedCompanyMemory implements CompanyMemory {
  constructor(
    private readonly authoritative: PostgresCompanyMemory,
    private readonly derived: DerivedMemoryBackend,
    private readonly logger: LanternLogger,
  ) {}

  async recall(query: MemoryRecallQuery): Promise<readonly RecalledMemory[]> {
    return (await this.recallWithDiagnostics(query)).memories;
  }

  async recallWithDiagnostics(
    query: MemoryRecallQuery,
  ): Promise<MeasuredMemoryRecall> {
    if (!query.text?.trim() && (query.fromIds?.length ?? 0) === 0) {
      const memories = await this.authoritative.recall(query);
      return {
        memories,
        diagnostics: {
          backend: "postgres",
          candidateIds: memories.map((memory) => memory.id),
          returnedIds: memories.map((memory) => memory.id),
        },
      };
    }
    try {
      const hits = await this.derived.recall(query);
      const records = await this.authoritative.hydrate(
        hits.map((hit) => hit.id),
        query,
      );
      const ranking = new Map(hits.map((hit) => [hit.id, hit]));
      const recalled = records.map((record) => {
        const hit = ranking.get(record.id);
        return hit
          ? {
              ...record,
              recall: {
                score: hit.score,
                intent: hit.intent,
                matchedVia: hit.matchedVia,
                signals: hit.signals,
              },
            }
          : record;
      });
      this.logger.debug(
        {
          eventType: "memory.recall.ranked",
          candidateCount: hits.length,
          hydratedCount: recalled.length,
        },
        "Recalled authorized memory through Mnemon ranking",
      );
      return {
        memories: recalled,
        diagnostics: {
          backend: "mnemon",
          candidateIds: hits.map((hit) => hit.id),
          returnedIds: recalled.map((memory) => memory.id),
        },
      };
    } catch (error) {
      this.logger.warn(
        { err: normalizeError(error), eventType: "memory.recall.fallback" },
        "Recalled memory through the authoritative backend",
      );
      if (!query.text?.trim() && (query.fromIds?.length ?? 0) > 0) {
        // The authoritative backend has no graph; a fromIds-only follow-up
        // cannot be answered without the derived index. Returning unrelated
        // top-ranked memories would be misleading.
        return {
          memories: [],
          diagnostics: {
            backend: "postgres_fallback",
            candidateIds: [],
            returnedIds: [],
          },
        };
      }
      const memories = await this.authoritative.recall(query);
      return {
        memories,
        diagnostics: {
          backend: "postgres_fallback",
          candidateIds: memories.map((memory) => memory.id),
          returnedIds: memories.map((memory) => memory.id),
        },
      };
    }
  }

  link(request: MemoryLinkRequest) {
    return this.derived.link(request);
  }

  hydrate(ids: readonly string[], query: MemoryRecallQuery) {
    return this.authoritative.hydrate(ids, query);
  }

  retain(record: MemoryRecord) {
    return this.authoritative.retain(record);
  }
  reflect(question: string, query: MemoryRecallQuery) {
    return this.authoritative.reflect(question, query);
  }
  supersede(previousId: string, replacement: MemoryRecord) {
    return this.authoritative.supersede(previousId, replacement);
  }
  invalidate(memoryId: string, reason: string) {
    return this.authoritative.invalidate(memoryId, reason);
  }
  rebuild(scope: { companyId: string; applicationId: string | null }) {
    return this.authoritative.rebuild(scope);
  }
}
