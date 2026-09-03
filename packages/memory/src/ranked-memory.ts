import type { MemoryRecord } from "@lantern/company-model";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import type {
  CompanyMemory,
  DerivedMemoryBackend,
  MemoryRecallQuery,
} from "./types.js";
import type { PostgresCompanyMemory } from "./postgres-memory.js";

/** Mnemon ranks candidates; PostgreSQL remains the authorization and fact boundary. */
export class RankedCompanyMemory implements CompanyMemory {
  constructor(
    private readonly authoritative: PostgresCompanyMemory,
    private readonly derived: DerivedMemoryBackend,
    private readonly logger: LanternLogger,
  ) {}

  async recall(query: MemoryRecallQuery): Promise<readonly MemoryRecord[]> {
    if (!query.text?.trim()) return this.authoritative.recall(query);
    try {
      const ids = await this.derived.recall({ ...query, text: query.text });
      const records = await this.authoritative.hydrate(ids, query);
      this.logger.debug(
        {
          eventType: "memory.recall.ranked",
          candidateCount: ids.length,
          hydratedCount: records.length,
        },
        "Recalled authorized memory through Mnemon ranking",
      );
      return records;
    } catch (error) {
      this.logger.warn(
        { err: normalizeError(error), eventType: "memory.recall.fallback" },
        "Mnemon recall failed; using authoritative PostgreSQL ordering",
      );
      return this.authoritative.recall(query);
    }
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
