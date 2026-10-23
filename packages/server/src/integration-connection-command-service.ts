import {
  CompanySchemaId,
  companySchemaDocument,
  type IntegrationConnection,
  type Run,
} from "@lantern/company-model";
import type {
  IntegrationConnectionInput,
  IntegrationConnectionPatch,
  IntegrationConnectionEndpointInput,
  IntegrationConnectionEndpointView,
} from "@lantern/contracts";
import {
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  type IntegrationConnectionStore,
  type SupportEventStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { createHash, randomUUID } from "node:crypto";
import { schemaHash } from "@lantern/agent-runtime";
import type { RunControl } from "./routes/runs.js";

export class IntegrationConnectionCommandService {
  constructor(
    private readonly audit: AuditRecorder,
    private readonly integrationConnections?: IntegrationConnectionStore,
    private readonly runControl?: RunControl,
    private readonly supportEvents?: SupportEventStore,
  ) {}
  private integrationStore(): IntegrationConnectionStore {
    if (!this.integrationConnections)
      throw new Error("Integration connections are unavailable");
    return this.integrationConnections;
  }
  private supportEventStore(): SupportEventStore {
    if (!this.supportEvents)
      throw new Error("Support event ingestion is unavailable");
    return this.supportEvents;
  }

  async createIntegrationConnection(
    applicationId: string,
    input: IntegrationConnectionInput,
    actorId: string,
  ): Promise<IntegrationConnection> {
    const store = this.integrationStore();
    const connection = await store.create(applicationId, input, actorId);
    await this.audit({
      eventType: "integration.connection.created",
      message: `Integration connection ${connection.provider} was created`,
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: connection.id,
        provider: connection.provider,
        scope: connection.scope,
        enabled: connection.enabled,
        secretRef: connection.secretRef,
      },
    });
    return connection;
  }
  async updateIntegrationConnection(
    applicationId: string,
    connectionId: string,
    patch: IntegrationConnectionPatch,
    actorId: string,
  ): Promise<IntegrationConnection> {
    const connection = await this.integrationStore().update(
      applicationId,
      connectionId,
      patch,
    );
    await this.audit({
      eventType: "integration.connection.updated",
      message: `Integration connection ${connection.provider} was updated`,
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { connectionId, changedFields: Object.keys(patch).sort() },
    });
    return connection;
  }
  async setIntegrationConnectionEnabled(
    applicationId: string,
    connectionId: string,
    enabled: boolean,
    actorId: string,
  ): Promise<IntegrationConnection> {
    const connection = await this.integrationStore().setEnabled(
      applicationId,
      connectionId,
      enabled,
    );
    await this.audit({
      eventType: enabled
        ? "integration.connection.enabled"
        : "integration.connection.disabled",
      message: `Integration connection ${connection.provider} was ${enabled ? "enabled" : "disabled"}`,
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { connectionId },
    });
    return connection;
  }
  async checkIntegrationConnection(
    applicationId: string,
    connectionId: string,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl)
      throw new Error("Integration health checks are unavailable");
    const connection = await this.integrationStore().get(
      applicationId,
      connectionId,
    );
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    if (!connection.enabled)
      throw new IntegrationConnectionStateError(
        "Disabled connection cannot be checked",
      );
    const run = await this.runControl.create({
      companyId: connection.companyId,
      applicationId,
      role: "integration-monitor",
      capability: "integration.health.check",
      input: { connectionId },
      recipient: "worker",
      idempotencyKey: `integration-health:${connectionId}:${randomUUID()}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "integration.health.queued",
      message: `Integration health check queued for ${connection.provider}`,
      companyId: connection.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: { connectionId, provider: connection.provider },
    });
    return run;
  }
  async listIntegrationConnectionEndpoints(
    applicationId: string,
    connectionId: string,
  ): Promise<readonly IntegrationConnectionEndpointView[]> {
    return this.supportEventStore().listEndpoints(applicationId, connectionId);
  }
  async createIntegrationConnectionEndpoint(
    applicationId: string,
    connectionId: string,
    input: IntegrationConnectionEndpointInput,
    actorId: string,
  ): Promise<IntegrationConnectionEndpointView> {
    const endpoint = await this.supportEventStore().createEndpoint(
      applicationId,
      connectionId,
      input,
      actorId,
    );
    await this.audit({
      eventType: "integration.endpoint.created",
      message: `Integration endpoint ${endpoint.endpointKind} was created`,
      companyId: endpoint.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId,
        endpointId: endpoint.id,
        provider: endpoint.provider,
        endpointKind: endpoint.endpointKind,
        externalAccountRef: createHash("sha256")
          .update(endpoint.externalAccountId)
          .digest("hex")
          .slice(0, 12),
        externalEndpointRef: createHash("sha256")
          .update(endpoint.externalEndpointId)
          .digest("hex")
          .slice(0, 12),
        authenticationScheme: endpoint.authenticationScheme,
      },
    });
    return endpoint;
  }
  async setIntegrationConnectionEndpointEnabled(
    applicationId: string,
    connectionId: string,
    endpointId: string,
    enabled: boolean,
    actorId: string,
  ): Promise<IntegrationConnectionEndpointView> {
    const endpoint = await this.supportEventStore().setEndpointEnabled(
      applicationId,
      connectionId,
      endpointId,
      enabled,
    );
    await this.audit({
      eventType: enabled
        ? "integration.endpoint.enabled"
        : "integration.endpoint.disabled",
      message: `Integration endpoint ${endpoint.endpointKind} was ${enabled ? "enabled" : "disabled"}`,
      companyId: endpoint.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { connectionId, endpointId },
    });
    return endpoint;
  }
}
