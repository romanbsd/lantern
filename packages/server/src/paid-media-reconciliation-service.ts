import {
  adportProvider,
  paidMediaAccountIdentity,
  PaidMediaBindingInputSchema,
  PaidMediaCollectionQueueRequestSchema,
  PaidMediaReportQuerySchema,
  type PaidMediaBindingInput,
  type PaidMediaCollectionQueueRequest,
  paidMediaCollectionCapability,
  isPaidMediaConnectionEligible,
} from "@lantern/contracts";
import type {
  ApplicationStore,
  IntegrationConnectionStore,
  PostgresPaidMediaReconciliationStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { queueCapabilityRunFromConnection } from "./capability-run-queue.js";
import type { RunControl } from "./routes/runs.js";

export class PaidMediaNotFoundError extends Error {
  override readonly name = "PaidMediaNotFoundError";
}

export class PaidMediaBindingRejectedError extends Error {
  override readonly name = "PaidMediaBindingRejectedError";
}

export class PaidMediaCollectionRejectedError extends Error {
  override readonly name = "PaidMediaCollectionRejectedError";
}

export type PaidMediaStore = Pick<
  PostgresPaidMediaReconciliationStore,
  | "createBinding"
  | "getBinding"
  | "listBindings"
  | "latestRevisions"
  | "listFindings"
>;

/**
 * Read-only paid-media reconciliation. Bindings declare trust; nothing here
 * reserves funds, changes campaigns, or enqueues external actions.
 */
export class PaidMediaReconciliationService {
  constructor(
    private readonly applications: Pick<ApplicationStore, "companyId" | "list">,
    private readonly connections: Pick<IntegrationConnectionStore, "get">,
    private readonly store: PaidMediaStore,
    private readonly audit: AuditRecorder,
    private readonly runControl?: RunControl,
  ) {}

  async createBinding(
    applicationId: string,
    raw: PaidMediaBindingInput,
    actorId: string,
  ) {
    const input = PaidMediaBindingInputSchema.parse(raw);
    const companyId = await this.requireApplication(applicationId);
    // Application-scoped lookup: another application's connection is absent.
    const connection = await this.connections.get(
      applicationId,
      input.connectionId,
    );
    if (!connection)
      throw new PaidMediaNotFoundError("Integration connection was not found");
    const accountIdentity = paidMediaAccountIdentity(
      input.upstreamProvider,
      input.providerAccountId,
    );
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      connection.provider !== adportProvider
    )
      throw new PaidMediaBindingRejectedError(
        "Paid-media bindings require an application-scoped adport connection",
      );
    if (connection.accountIdentity !== accountIdentity)
      throw new PaidMediaBindingRejectedError(
        "Connection account identity differs from the bound provider account",
      );
    const result = await this.store.createBinding({
      ...input,
      companyId,
      applicationId,
      accountIdentity,
      createdBy: actorId,
    });
    await this.audit({
      eventType: "paid_media.binding_created",
      message: "Paid-media reconciliation binding recorded",
      applicationId,
      companyId,
      actor: { kind: "human", id: actorId },
      metadata: {
        bindingId: result.binding.id,
        connectionId: result.binding.connectionId,
        accountIdentity,
        currency: result.binding.currency,
        reportingTimezone: result.binding.reportingTimezone,
        allowedCampaignCount: result.binding.allowedCampaignIds.length,
        replayed: result.replayed,
      },
    });
    return result;
  }

  async listBindings(applicationId: string) {
    await this.requireApplication(applicationId);
    return this.store.listBindings(applicationId);
  }

  async queueCollection(
    applicationId: string,
    raw: PaidMediaCollectionQueueRequest,
    actorId: string,
  ) {
    const input = PaidMediaCollectionQueueRequestSchema.parse(raw);
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application)
      throw new PaidMediaNotFoundError("Application was not found");
    if (application.status !== "active")
      throw new PaidMediaCollectionRejectedError("Application is not active");
    const binding = await this.getBinding(applicationId, input.bindingId);
    if (!binding.enabled)
      throw new PaidMediaCollectionRejectedError(
        "Paid-media binding is disabled",
      );
    if (!this.runControl)
      throw new PaidMediaCollectionRejectedError(
        "Collection worker is unavailable",
      );
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: binding.connectionId,
      actorId,
      assertConnection: (connection) =>
        !isPaidMediaConnectionEligible(
          connection,
          applicationId,
          binding.accountIdentity,
        )
          ? "Connection cannot collect for this paid-media binding"
          : null,
      role: "paid-media-reconciler",
      capability: paidMediaCollectionCapability,
      input: {
        provider: adportProvider,
        bindingId: binding.id,
        expectedAccountIdentity: binding.accountIdentity,
        expectedCurrency: binding.currency,
        expectedReportingTimezone: binding.reportingTimezone,
        lookbackDays: input.lookbackDays,
        includePartialDay: input.includePartialDay,
        rowLimit: input.rowLimit,
        freshnessHours: input.freshnessHours,
      },
      idempotencyKey: `paid-media:${binding.id}:${input.requestId}`,
      auditEventType: "paid_media.collection_queued",
      auditMessage: "Read-only paid-media reconciliation queued",
      auditMetadata: () => ({
        bindingId: binding.id,
        connectionId: binding.connectionId,
        lookbackDays: input.lookbackDays,
      }),
    });
    return run;
  }

  async getBinding(applicationId: string, bindingId: string) {
    await this.requireApplication(applicationId);
    const binding = await this.store.getBinding(applicationId, bindingId);
    if (!binding)
      throw new PaidMediaNotFoundError("Paid-media binding was not found");
    return binding;
  }

  async latestReports(
    applicationId: string,
    bindingId: string,
    query: { from: string; to: string },
  ) {
    const { from, to } = PaidMediaReportQuerySchema.parse(query);
    await this.getBinding(applicationId, bindingId);
    return this.store.latestRevisions(applicationId, bindingId, from, to);
  }

  async listFindings(
    applicationId: string,
    bindingId: string | undefined,
    limit: number,
  ) {
    if (bindingId) await this.getBinding(applicationId, bindingId);
    else await this.requireApplication(applicationId);
    // One extra row makes truncation visible instead of silent.
    const rows = await this.store.listFindings(
      applicationId,
      bindingId,
      limit + 1,
    );
    return { findings: rows.slice(0, limit), hasMore: rows.length > limit };
  }

  private async requireApplication(applicationId: string): Promise<string> {
    const companyId = await this.applications.companyId(applicationId as never);
    if (!companyId)
      throw new PaidMediaNotFoundError("Application was not found");
    return companyId;
  }
}
