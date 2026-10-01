import {
  CompanySchemaId,
  companySchemaDocument,
  type IntegrationConnection,
  type Run,
} from "@lantern/company-model";
import {
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  type IntegrationConnectionStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { schemaHash } from "@lantern/agent-runtime";
import type { RunControl } from "./routes/runs.js";

const companySchemaHash = schemaHash(companySchemaDocument());

export type QueueCapabilityRunFromConnectionOptions = {
  runControl: RunControl;
  connections: Pick<IntegrationConnectionStore, "get">;
  audit: AuditRecorder;
  applicationId: string;
  connectionId: string;
  actorId: string;
  /**
   * Returns a rejection message when the connection cannot run this
   * capability, or null when the connection is authorized.
   */
  assertConnection: (connection: IntegrationConnection) => string | null;
  role: string;
  roleRevision?: string;
  capability: string;
  input: unknown;
  idempotencyKey: string;
  auditEventType: string;
  auditMessage: string;
  auditMetadata: (connection: IntegrationConnection) => Record<string, unknown>;
};

/**
 * Shared mechanics for operator-queued capability runs that start from an
 * integration connection: load the connection, run a caller predicate, create
 * the run, and write one audit event.
 */
export async function queueCapabilityRunFromConnection(
  options: QueueCapabilityRunFromConnectionOptions,
): Promise<{ run: Run; connection: IntegrationConnection }> {
  const connection = await options.connections.get(
    options.applicationId,
    options.connectionId,
  );
  if (!connection) {
    throw new IntegrationConnectionNotFoundError(
      "Integration connection not found",
    );
  }
  const rejection = options.assertConnection(connection);
  if (rejection) {
    throw new IntegrationConnectionStateError(rejection);
  }
  const run = await options.runControl.create({
    companyId: connection.companyId,
    applicationId: options.applicationId,
    role: options.role,
    ...(options.roleRevision ? { roleRevision: options.roleRevision } : {}),
    capability: options.capability,
    input: options.input,
    recipient: "worker",
    idempotencyKey: options.idempotencyKey,
    requestedBy: { kind: "human", id: options.actorId },
    schemaRef: CompanySchemaId,
    schemaHash: companySchemaHash,
    parentRunId: null,
    deadline: null,
  });
  await options.audit({
    eventType: options.auditEventType,
    message: options.auditMessage,
    companyId: connection.companyId,
    applicationId: options.applicationId,
    runId: run.id,
    actor: { kind: "human", id: options.actorId },
    metadata: options.auditMetadata(connection),
  });
  return { run, connection };
}

export async function queueCapabilityRunWithoutConnection(options: {
  runControl: RunControl;
  audit: AuditRecorder;
  companyId: string;
  applicationId: string;
  actorId: string;
  role: string;
  roleRevision?: string;
  capability: string;
  input: unknown;
  idempotencyKey: string;
  auditEventType: string;
  auditMessage: string;
  auditMetadata: Record<string, unknown>;
}): Promise<Run> {
  const run = await options.runControl.create({
    companyId: options.companyId,
    applicationId: options.applicationId,
    role: options.role,
    ...(options.roleRevision ? { roleRevision: options.roleRevision } : {}),
    capability: options.capability,
    input: options.input,
    recipient: "worker",
    idempotencyKey: options.idempotencyKey,
    requestedBy: { kind: "human", id: options.actorId },
    schemaRef: CompanySchemaId,
    schemaHash: companySchemaHash,
    parentRunId: null,
    deadline: null,
  });
  await options.audit({
    eventType: options.auditEventType,
    message: options.auditMessage,
    companyId: options.companyId,
    applicationId: options.applicationId,
    runId: run.id,
    actor: { kind: "human", id: options.actorId },
    metadata: options.auditMetadata,
  });
  return run;
}
