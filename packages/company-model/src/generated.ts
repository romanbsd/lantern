/* Generated from schemas/company.schema.json. Do not edit directly. */

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
export type Uuid = string;
export type Sha256 = string;

export interface Actor {
  kind: "human" | "agent" | "service";
  id: string;
}

export interface Provenance {
  kind: "evidence" | "upstream" | "model" | "tool" | "human";
  source: string;
  observedAt: string;
  contentSha256: Sha256;
  revision?: string | null;
}

export interface Company {
  id: Uuid;
  type: "company";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: null;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  name: string;
  slug: string;
  status: "active" | "paused" | "retired";
}

export interface Application {
  id: Uuid;
  type: "application";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  name: string;
  slug: string;
  status: "draft" | "active" | "paused" | "retired";
  timezone: string;
  defaultMonthlyBudgetMicros: string;
  openSoulProjectId?: string | null;
}

export interface Evidence {
  id: Uuid;
  type: "evidence";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  source: string;
  observedAt: string;
  content: JsonValue;
  contentSha256: Sha256;
  confidence: number;
  sensitivity: "public" | "internal" | "confidential" | "restricted";
  artifactId?: Uuid | null;
  expiresAt?: string | null;
}

export interface RawArtifact {
  id: Uuid;
  type: "raw_artifact";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  provider: string;
  stream: string;
  sourceId: string;
  mediaType: string;
  encoding: "utf8" | "base64";
  content: string;
  contentSha256: Sha256;
  byteSize: number;
  collectedAt: string;
  sourceUpdatedAt: string | null;
  sensitivity: "public" | "internal" | "confidential" | "restricted";
}

export interface MetricSeries {
  id: Uuid;
  type: "metric_series";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  provider: string;
  stream: string;
  metric: string;
  unit: string;
  dimensions: Record<string, JsonValue>;
  definitionSha256: Sha256;
}

export interface MetricObservation {
  id: Uuid;
  type: "metric_observation";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  seriesId: Uuid;
  windowStart: string;
  windowEnd: string;
  value: string;
  identityCoverage: number;
  attributionConfidence: number;
  rawArtifactId: Uuid;
  normalizationRevision: string;
  normalizedAt: string;
  freshUntil: string;
}

export interface CollectionCursor {
  id: Uuid;
  type: "collection_cursor";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  provider: string;
  stream: string;
  cursor: JsonValue;
  cursorSha256: Sha256;
  watermarkAt: string | null;
  lastAttemptAt: string;
  lastSuccessAt: string | null;
  freshUntil: string | null;
  status: "never" | "healthy" | "stale" | "failed";
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string;
  version: number;
}

export interface Run {
  id: Uuid;
  type: "run";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  role: string;
  capability: string;
  status:
    | "queued"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "dead_letter";
  input: JsonValue;
  output?: JsonValue;
  error?: JsonValue | null;
  parentRunId: Uuid | null;
  roleRevision?: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface AgentMessage {
  id: Uuid;
  type: "agent_message";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  runId: Uuid;
  sender: string;
  recipient: string;
  kind:
    | "command"
    | "progress"
    | "result"
    | "failure"
    | "cancel"
    | "input_request"
    | "input_response";
  capability: string;
  payload: JsonValue;
  schemaRef: string;
  schemaHash: Sha256;
  idempotencyKey: string;
  sequence: number;
  deadline: string | null;
  replyTo: Uuid | null;
}

export interface ExternalAction {
  id: Uuid;
  type: "external_action";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  runId: Uuid | null;
  capability: string;
  riskClass: number;
  status:
    | "proposed"
    | "pending_approval"
    | "approved"
    | "executing"
    | "succeeded"
    | "failed"
    | "reconciling"
    | "rejected"
    | "cancelled";
  request: JsonValue;
  requestSha256: Sha256;
  idempotencyKey: string;
  approvalId: Uuid | null;
  providerReference: string | null;
}

export interface AgentResult {
  summary: string;
  artifacts: readonly { type: string; uri: string; sha256: Sha256 }[];
  proposedActions: readonly {
    capability: string;
    riskClass: number;
    request: JsonValue;
  }[];
  delegationCandidates: readonly {
    key: string;
    roleId: string;
    capability: string;
    objective: string;
    evidenceIds: readonly Uuid[];
  }[];
  memoryCitations: readonly Uuid[];
  memoryCandidates: readonly {
    memoryClass:
      "episodic" | "semantic" | "procedural" | "decision" | "directive";
    content: string;
    confidence: number;
    evidenceIds: readonly Uuid[];
  }[];
  memoryLinks?: readonly {
    sourceId: Uuid;
    targetId: Uuid;
    edgeType: "temporal" | "semantic" | "causal" | "entity";
    weight?: number;
  }[];
  lifecycleCandidates: {
    observations: readonly {
      key: string;
      sourceType: "ga4" | "gsc" | "pagespeed" | "web" | "experiment";
      statement: string;
      evidenceIds: readonly Uuid[];
      confidence: number;
      expiresAt?: string;
    }[];
    opportunities: readonly {
      key: string;
      observationKeys: readonly string[];
      audience: string;
      topic: string;
      whyNow: string;
      productConnection: string;
      suggestedHypothesis: string;
      estimatedHalfLifeDays: number;
      confidence: number;
      risk: "low" | "medium" | "high" | "critical";
    }[];
    hypotheses: readonly {
      key: string;
      opportunityKeys: readonly string[];
      statement: string;
      falsificationCondition: string;
      audience: string;
      confidence: number;
    }[];
  };
  contentReviewCritique: {
    assetId: Uuid;
    contentSha256: Sha256;
    policyRevision: Sha256;
    locale: string;
    verdict: "passed" | "failed" | "escalated";
    summary: string;
    confidence: number;
    findings: readonly {
      category: "evidence" | "brand" | "platform" | "compliance" | "quality";
      severity: "error" | "warning" | "suggestion";
      field:
        "title" | "content" | "callToAction" | "locale" | "risk" | "general";
      message: string;
      evidenceIds: readonly Uuid[];
    }[];
  } | null;
}

export interface MemoryRecord {
  id: Uuid;
  type: "memory_record";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid | null;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  memoryClass:
    "episodic" | "semantic" | "procedural" | "decision" | "directive";
  scope: "company" | "application" | "department" | "agent";
  scopeId?: string | null;
  sensitivity: "public" | "internal" | "confidential" | "restricted";
  content: string;
  confidence: number;
  validFrom: string;
  validUntil: string | null;
  evidenceIds: readonly Uuid[];
  supersedesId: Uuid | null;
  invalidatedAt: string | null;
}

export interface IntegrationConnection {
  id: Uuid;
  type: "integration_connection";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid | null;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  scope: "application" | "portfolio";
  provider: string;
  displayName: string;
  capabilities: readonly string[];
  secretRef: string | null;
  grantedScopes: readonly string[];
  accountIdentity: string;
  manifestRevision: string;
  enabled: boolean;
  health: {
    status:
      | "unchecked"
      | "checking"
      | "healthy"
      | "expired"
      | "under_scoped"
      | "rate_limited"
      | "misconfigured"
      | "unavailable";
    code: string | null;
    message: string | null;
    retryAt: string | null;
  };
  lastCheckedAt: string | null;
  updatedAt: string;
}

export interface AdapterManifest {
  id: Uuid;
  type: "adapter_manifest";
  schemaVersion: "1.0.0";
  companyId: Uuid;
  applicationId: Uuid | null;
  createdAt: string;
  createdBy: Actor;
  traceId: Uuid;
  causationId: Uuid | null;
  correlationId: Uuid | null;
  provenance: readonly Provenance[];
  adapterId: string;
  adapterVersion: string;
  adapterType:
    | "control_plane"
    | "agent_transport"
    | "process_tool"
    | "service_connector"
    | "skill_source"
    | "store_release"
    | "engineering";
  upstream: { source: string; revision: string; license: string };
  capabilities: readonly string[];
  supportedSchemaVersions: readonly string[];
  secretRefs: readonly string[];
  allowedDestinations: readonly string[];
  riskClasses: readonly number[];
  timeoutMs: number;
  maxAttempts: number;
}

export type CompanyEntity =
  | Company
  | Application
  | Evidence
  | RawArtifact
  | MetricSeries
  | MetricObservation
  | CollectionCursor
  | Run
  | AgentMessage
  | ExternalAction
  | MemoryRecord
  | AdapterManifest
  | IntegrationConnection;
