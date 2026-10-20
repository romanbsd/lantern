import {
  SupportProductSignalExtractLabelInputSchema,
  ApplicationIdSchema,
  SupportProductClusterDispositionInputSchema,
  SupportProductClusterProposeInputSchema,
  SupportProductMaterializeInputSchema,
  SupportProductSignalDispositionInputSchema,
  SupportProductSignalProposeInputSchema,
  SupportProductSignalSupersedeInputSchema,
  type SupportProductCluster,
  type SupportProductClusterDispositionInput,
  type SupportProductClusterEvent,
  type SupportProductClusterProposeInput,
  type SupportProductMaterialization,
  type SupportProductMaterializeInput,
  type SupportProductSignal,
  type SupportProductSignalExtractLabelInput,
  type SupportProductSignalDispositionInput,
  type SupportProductSignalEvent,
  type SupportProductSignalProposeInput,
  type SupportProductSignalSupersedeInput,
} from "@lantern/contracts";
import type {
  ApplicationStore,
  PostgresSupportProductSignalStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { missingApplication } from "./operator-command-helpers.js";

export class SupportProductSignalService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly signals: PostgresSupportProductSignalStore,
    private readonly audit: AuditRecorder,
  ) {}

  async proposeSignal(
    applicationId: string,
    rawInput: SupportProductSignalProposeInput,
    actorId: string,
  ): Promise<SupportProductSignal> {
    const input = SupportProductSignalProposeInputSchema.parse(rawInput);
    const companyId = await this.companyId(applicationId);
    const signal = await this.signals.proposeSignal(
      applicationId,
      input,
      actorId,
    );
    await this.auditMutation(
      companyId,
      applicationId,
      actorId,
      "support_product_signal.proposed",
      {
        signalId: signal.id,
        requestId: input.requestId,
        canonicalSha256: signal.canonicalSha256,
        evidenceCount: input.sourceEvidenceIds.length,
        signalKind: signal.signalKind,
      },
    );
    return signal;
  }

  async extractLabel(
    applicationId: string,
    rawInput: SupportProductSignalExtractLabelInput,
    actorId: string,
  ): Promise<SupportProductSignal> {
    const input = SupportProductSignalExtractLabelInputSchema.parse(rawInput);
    const companyId = await this.companyId(applicationId);
    const signal = await this.signals.extractLabel(
      applicationId,
      input,
      actorId,
    );
    await this.auditMutation(
      companyId,
      applicationId,
      actorId,
      "support_product_signal.label_extracted",
      {
        signalId: signal.id,
        canonicalSha256: signal.canonicalSha256,
        evidenceCount: signal.sourceEvidenceIds.length,
        signalKind: signal.signalKind,
        extractorId: signal.extractor.id,
        extractorRevision: signal.extractor.revision,
      },
    );
    return signal;
  }

  async dispositionSignal(
    applicationId: string,
    signalId: string,
    rawInput: SupportProductSignalDispositionInput,
    actorId: string,
  ): Promise<SupportProductSignal> {
    const input = SupportProductSignalDispositionInputSchema.parse(rawInput);
    const companyId = await this.companyId(applicationId);
    const signal = await this.signals.dispositionSignal(
      applicationId,
      signalId,
      input,
      actorId,
    );
    await this.auditMutation(
      companyId,
      applicationId,
      actorId,
      "support_product_signal.dispositioned",
      {
        signalId: signal.id,
        requestId: input.requestId,
        status: signal.status,
        version: signal.version,
        canonicalSha256: signal.canonicalSha256,
      },
    );
    return signal;
  }

  async supersedeSignal(
    applicationId: string,
    signalId: string,
    rawInput: SupportProductSignalSupersedeInput,
    actorId: string,
  ): Promise<SupportProductSignal> {
    const input = SupportProductSignalSupersedeInputSchema.parse(rawInput);
    const companyId = await this.companyId(applicationId);
    const signal = await this.signals.supersedeSignal(
      applicationId,
      signalId,
      input,
      actorId,
    );
    await this.auditMutation(
      companyId,
      applicationId,
      actorId,
      "support_product_signal.superseded",
      {
        signalId: signal.id,
        supersededSignalId: signalId,
        requestId: input.requestId,
        canonicalSha256: signal.canonicalSha256,
      },
    );
    return signal;
  }

  async proposeCluster(
    applicationId: string,
    rawInput: SupportProductClusterProposeInput,
    actorId: string,
  ): Promise<SupportProductCluster> {
    const input = SupportProductClusterProposeInputSchema.parse(rawInput);
    const companyId = await this.companyId(applicationId);
    const cluster = await this.signals.proposeCluster(
      applicationId,
      input,
      actorId,
    );
    await this.auditMutation(
      companyId,
      applicationId,
      actorId,
      "support_product_cluster.proposed",
      {
        clusterId: cluster.id,
        requestId: input.requestId,
        canonicalSha256: cluster.canonicalSha256,
        memberCount: input.memberSignalIds.length,
        distinctSourceCount: cluster.distinctSourceCount,
        signalKind: cluster.signalKind,
      },
    );
    return cluster;
  }

  async dispositionCluster(
    applicationId: string,
    clusterId: string,
    rawInput: SupportProductClusterDispositionInput,
    actorId: string,
  ): Promise<SupportProductCluster> {
    const input = SupportProductClusterDispositionInputSchema.parse(rawInput);
    const companyId = await this.companyId(applicationId);
    const cluster = await this.signals.dispositionCluster(
      applicationId,
      clusterId,
      input,
      actorId,
    );
    await this.auditMutation(
      companyId,
      applicationId,
      actorId,
      "support_product_cluster.dispositioned",
      {
        clusterId: cluster.id,
        requestId: input.requestId,
        status: cluster.status,
        version: cluster.version,
        canonicalSha256: cluster.canonicalSha256,
      },
    );
    return cluster;
  }

  async materializeCluster(
    applicationId: string,
    clusterId: string,
    rawInput: SupportProductMaterializeInput,
    actorId: string,
  ): Promise<SupportProductMaterialization> {
    const input = SupportProductMaterializeInputSchema.parse(rawInput);
    const companyId = await this.companyId(applicationId);
    const materialization = await this.signals.materializeCluster(
      applicationId,
      clusterId,
      input,
      actorId,
    );
    await this.auditMutation(
      companyId,
      applicationId,
      actorId,
      "support_product_cluster.materialized",
      {
        clusterId,
        materializationId: materialization.id,
        feedbackId: materialization.feedbackId,
        evidenceId: materialization.evidenceId,
        requestId: input.requestId,
        clusterVersion: materialization.clusterVersion,
        category: materialization.category,
      },
    );
    return materialization;
  }

  listSignals(applicationId: string): Promise<readonly SupportProductSignal[]> {
    return this.signals.listSignals(ApplicationIdSchema.parse(applicationId));
  }

  getSignal(
    applicationId: string,
    signalId: string,
  ): Promise<SupportProductSignal> {
    return this.signals.getSignal(
      ApplicationIdSchema.parse(applicationId),
      signalId,
    );
  }

  signalHistory(
    applicationId: string,
    signalId: string,
  ): Promise<readonly SupportProductSignalEvent[]> {
    return this.signals.signalHistory(
      ApplicationIdSchema.parse(applicationId),
      signalId,
    );
  }

  listClusters(
    applicationId: string,
  ): Promise<readonly SupportProductCluster[]> {
    return this.signals.listClusters(ApplicationIdSchema.parse(applicationId));
  }

  getCluster(
    applicationId: string,
    clusterId: string,
  ): Promise<SupportProductCluster> {
    return this.signals.getCluster(
      ApplicationIdSchema.parse(applicationId),
      clusterId,
    );
  }

  clusterHistory(
    applicationId: string,
    clusterId: string,
  ): Promise<readonly SupportProductClusterEvent[]> {
    return this.signals.clusterHistory(
      ApplicationIdSchema.parse(applicationId),
      clusterId,
    );
  }

  materialization(
    applicationId: string,
    clusterId: string,
  ): Promise<SupportProductMaterialization | null> {
    return this.signals.materialization(
      ApplicationIdSchema.parse(applicationId),
      clusterId,
    );
  }

  private async companyId(applicationId: string): Promise<string> {
    const scoped = ApplicationIdSchema.parse(applicationId);
    const companyId = await this.applications.companyId(scoped);
    if (!companyId) throw missingApplication(applicationId);
    return companyId;
  }

  private async auditMutation(
    companyId: string,
    applicationId: string,
    actorId: string,
    eventType: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.audit({
      eventType,
      message: "Support product signal mutation recorded",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata,
    });
  }
}
