export const AuditLevels = ["info", "warn", "error"] as const;
export type AuditLevel = (typeof AuditLevels)[number];

export type AuditActor = {
  kind: "human" | "agent" | "service" | "system";
  id: string;
};

export type AuditEventInput = {
  eventType: string;
  level?: AuditLevel;
  service: string;
  message: string;
  companyId?: string | null;
  applicationId?: string | null;
  runId?: string | null;
  actor?: AuditActor | null;
  requestId?: string | null;
  traceId?: string | null;
  correlationId?: string | null;
  source?: string | null;
  metadata?: Readonly<Record<string, unknown>>;
};

export type AuditEvent = AuditEventInput & {
  id: string;
  occurredAt: string;
  level: AuditLevel;
};

export type AuditEventQuery = {
  text?: string;
  level?: AuditLevel;
  eventType?: string;
  applicationId?: string;
  runId?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit: number;
};

export type AuditEventPage = {
  events: readonly AuditEvent[];
  nextCursor: string | null;
};

export interface AuditSink {
  record(event: AuditEventInput): Promise<void>;
}

export interface AuditEventReader {
  search(query: AuditEventQuery): Promise<AuditEventPage>;
}

export interface AuditStore extends AuditSink, AuditEventReader {
  purgeOlderThan(retentionDays: number): Promise<number>;
}

export type AuditRecorderEvent = Omit<AuditEventInput, "service">;
export type AuditRecorder = (event: AuditRecorderEvent) => Promise<void>;
