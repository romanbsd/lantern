import type { MemoryRecord } from "@lantern/company-model";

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
  recall(query: MemoryRecallQuery): Promise<readonly MemoryRecord[]>;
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
  recall(
    query: MemoryRecallQuery & { text: string },
  ): Promise<readonly string[]>;
  reflect(question: string, records: readonly MemoryRecord[]): Promise<string>;
  health(): Promise<{ ready: boolean; degraded?: boolean; reason?: string }>;
  inspect(scope: {
    companyId: string;
    applicationId: string | null;
  }): Promise<{ ids: readonly string[]; indexSize: number }>;
  close(): Promise<void>;
}
