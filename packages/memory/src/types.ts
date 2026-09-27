import type { MemoryRecord } from "@lantern/company-model";
import type {
  EdgeType,
  RecallHit,
  RecallIntent,
  RecallSignals,
} from "@romanbsd/mnemon-core";

export type MemoryRecallIntent = RecallIntent;
export type MemoryRecallBackend = "postgres" | "mnemon" | "postgres_fallback";

export type MemoryRecallQuery = {
  companyId: string;
  applicationId: string | null;
  includeCompanyMemory?: boolean;
  memoryClass?: MemoryRecord["memoryClass"];
  scope?: MemoryRecord["scope"];
  scopeId?: string | null;
  temporalContext?: string;
  permittedSensitivity?: readonly MemoryRecord["sensitivity"][];
  limit?: number;
  /** Natural-language ranking query. PostgreSQL ignores it; derived indexes use it. */
  text?: string;
  /** Mnemon intent override. Omitted when the derived index should classify the query. */
  intent?: MemoryRecallIntent;
  /** Walk Mnemon neighbors from IDs already authorized for this run. */
  fromIds?: readonly string[];
};

export type DerivedRecallHit = {
  id: string;
  score: number;
  intent: MemoryRecallIntent;
  matchedVia: RecallHit["matchedVia"];
  signals: RecallSignals;
};

export type RecalledMemory = MemoryRecord & {
  recall?: {
    score: number;
    intent: MemoryRecallIntent;
    matchedVia: RecallHit["matchedVia"];
    signals: RecallSignals;
  };
};

export type MemoryRecallDiagnostics = {
  backend: MemoryRecallBackend;
  candidateIds: readonly string[];
  returnedIds: readonly string[];
};

export type MeasuredMemoryRecall = {
  memories: readonly RecalledMemory[];
  diagnostics: MemoryRecallDiagnostics;
};

export type MemoryLinkRequest = {
  companyId: string;
  applicationId: string | null;
  sourceId: string;
  targetId: string;
  edgeType: EdgeType;
  weight?: number;
};

export type MemoryReflection = {
  query: string;
  records: readonly MemoryRecord[];
  synthesis: string | null;
  backend: "postgres" | "mnemon";
};

export type MemoryRebuildReport = {
  queued: number;
  scope: { companyId: string; applicationId: string | null };
};

export interface CompanyMemory {
  retain(record: MemoryRecord): Promise<MemoryRecord>;
  recall(query: MemoryRecallQuery): Promise<readonly RecalledMemory[]>;
  link(request: MemoryLinkRequest): Promise<void>;
  /** Re-authorize candidate IDs against current canonical rows and policy. */
  hydrate(
    ids: readonly string[],
    query: MemoryRecallQuery,
  ): Promise<readonly MemoryRecord[]>;
  reflect(
    question: string,
    query: MemoryRecallQuery,
  ): Promise<MemoryReflection>;
  supersede(
    previousId: string,
    replacement: MemoryRecord,
  ): Promise<MemoryRecord>;
  invalidate(memoryId: string, reason: string): Promise<void>;
  rebuild(scope: {
    companyId: string;
    applicationId: string | null;
  }): Promise<MemoryRebuildReport>;
}

export interface DerivedMemoryBackend {
  readonly name: string;
  index(record: MemoryRecord): Promise<string>;
  remove(record: MemoryRecord): Promise<void>;
  replace(
    scope: { companyId: string; applicationId: string | null },
    records: readonly MemoryRecord[],
  ): Promise<void>;
  recall(query: MemoryRecallQuery): Promise<readonly DerivedRecallHit[]>;
  link(request: MemoryLinkRequest): Promise<void>;
  reflect(question: string, records: readonly MemoryRecord[]): Promise<string>;
  health(): Promise<{ ready: boolean; degraded?: boolean; reason?: string }>;
  inspect(scope: {
    companyId: string;
    applicationId: string | null;
  }): Promise<{ ids: readonly string[]; indexSize: number }>;
  close(): Promise<void>;
}
