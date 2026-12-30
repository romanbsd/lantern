import { ApplicationIdSchema } from "@lantern/contracts";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type {
  ApplicationStore,
  PostgresSupportProductSignalStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { SupportProductSignalService } from "../src/support-product-signal-service.js";

const applicationId = ApplicationIdSchema.parse(
  "51515151-5151-4151-8151-515151515151",
);
const signalId = "11111111-1111-4111-8111-111111111111";
const clusterId = "33333333-3333-4333-8333-333333333333";
const requestId = "22222222-2222-4222-8222-222222222222";

function serviceWith(store: Partial<PostgresSupportProductSignalStore>) {
  const audits: Array<Record<string, unknown>> = [];
  const audit = (async (event: { metadata?: Record<string, unknown> }) => {
    audits.push(event.metadata ?? {});
  }) as AuditRecorder;
  const applications = {
    companyId: async () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  } as unknown as ApplicationStore;
  return {
    audits,
    service: new SupportProductSignalService(
      applications,
      store as PostgresSupportProductSignalStore,
      audit,
    ),
  };
}

describe("SupportProductSignalService", () => {
  it("keeps the operator as actor and audits label extraction without source metadata", async () => {
    const proposed = {
      id: signalId,
      applicationId,
      locale: null,
      appVersion: null,
      occurredAt: {
        start: "2026-09-01T00:00:00.000Z",
        end: "2026-09-02T00:00:00.000Z",
      },
      releaseId: null,
      releaseLinked: false,
      supersedesSignalId: null,
      recallBlocked: false,
      createdAt: "2026-09-02T01:00:00Z",
      updatedAt: "2026-09-02T01:00:00Z",
      signalKind: "bug" as const,
      status: "proposed" as const,
      version: 1,
      canonicalSha256: "b".repeat(64),
      statement: "fixed statement",
      sourceEvidenceIds: ["44444444-4444-4444-8444-444444444444"],
      confidence: 0,
      extractor: {
        kind: "deterministic" as const,
        id: "support-label",
        revision: "support-label-v1",
      },
    };
    const extractLabel = vi.fn(
      async (_app: string, _input: unknown, actor: string) => {
        expect(actor).toBe("operator-1");
        return proposed;
      },
    );
    const { audits, service } = serviceWith({ extractLabel });
    const result = await service.extractLabel(
      applicationId,
      {
        sourceEvidenceId: "44444444-4444-4444-8444-444444444444",
        signalKind: "bug" as const,
      },
      "operator-1",
    );
    expect(result).toBe(proposed);
    expect(extractLabel).toHaveBeenCalledOnce();
    expect(JSON.stringify(audits)).not.toContain("fixed statement");
    expect(audits[0]).toMatchObject({
      signalId,
      signalKind: "bug" as const,
      extractorId: "support-label",
    });
  });

  it("audits ids and digests without the derived statement", async () => {
    const statement = "Calendar export fails after the latest update";
    const signal = {
      id: signalId,
      signalKind: "bug" as const,
      status: "validated" as const,
      version: 2,
      canonicalSha256: "b".repeat(64),
      statement,
      supersedesSignalId: signalId,
    };
    const cluster = {
      id: clusterId,
      signalKind: "bug" as const,
      status: "validated" as const,
      version: 2,
      canonicalSha256: "c".repeat(64),
      distinctSourceCount: 1,
      summary: statement,
    };
    const materialization = {
      id: randomUUID(),
      feedbackId: randomUUID(),
      evidenceId: randomUUID(),
      clusterVersion: 2,
      category: "bug_report",
    };
    const { audits, service } = serviceWith({
      proposeSignal: vi.fn().mockResolvedValue(signal),
      dispositionSignal: vi.fn().mockResolvedValue(signal),
      supersedeSignal: vi.fn().mockResolvedValue(signal),
      proposeCluster: vi.fn().mockResolvedValue(cluster),
      dispositionCluster: vi.fn().mockResolvedValue(cluster),
      materializeCluster: vi.fn().mockResolvedValue(materialization),
      listSignals: vi.fn().mockResolvedValue([signal]),
      getSignal: vi.fn().mockResolvedValue(signal),
      signalHistory: vi.fn(async () => []),
      listClusters: vi.fn().mockResolvedValue([cluster]),
      getCluster: vi.fn().mockResolvedValue(cluster),
      clusterHistory: vi.fn(async () => []),
      materialization: vi.fn().mockResolvedValue(materialization),
    });
    const proposal = {
      requestId,
      signalKind: "bug" as const,
      statement,
      sourceEvidenceIds: ["44444444-4444-4444-8444-444444444444"],
      confidence: 0.4,

      locale: null,
      appVersion: null,
      releaseId: null,
      extractor: { kind: "human" as const, id: "operator-1", revision: "1" },
      occurredAt: {
        start: "2026-09-01T00:00:00.000Z",
        end: "2026-09-02T00:00:00.000Z",
      },
    };
    await service.proposeSignal(applicationId, proposal, "operator-1");
    await service.dispositionSignal(
      applicationId,
      signalId,
      {
        requestId,
        expectedVersion: 1,
        status: "validated" as const,
        reason: "Confirmed",
      },
      "operator-1",
    );
    await service.supersedeSignal(
      applicationId,
      signalId,
      {
        requestId,
        expectedVersion: 1,
        replacement: {
          locale: null,
          appVersion: null,
          releaseId: null,
          signalKind: proposal.signalKind,
          statement: proposal.statement,
          sourceEvidenceIds: proposal.sourceEvidenceIds,
          confidence: proposal.confidence,
          extractor: proposal.extractor,
          occurredAt: proposal.occurredAt,
        },
      },
      "operator-1",
    );
    await service.proposeCluster(
      applicationId,
      {
        requestId,
        signalKind: "bug" as const,
        title: "Export failure",
        summary: statement,

        locale: null,
        appVersion: null,
        memberSignalIds: [signalId],
        extractor: { kind: "human", id: "operator-1", revision: "1" },
      },
      "operator-1",
    );
    await service.dispositionCluster(
      applicationId,
      clusterId,
      {
        requestId,
        expectedVersion: 1,
        status: "validated" as const,
        reason: "Grouped",
      },
      "operator-1",
    );
    await service.materializeCluster(
      applicationId,
      clusterId,
      {
        requestId,
        expectedVersion: 2,
        painCategory: null,
        languageCategory: null,
        satisfactionCategory: null,
        platform: null,
      },
      "operator-1",
    );
    await service.listSignals(applicationId);
    await service.getSignal(applicationId, signalId);
    await service.signalHistory(applicationId, signalId);
    await service.listClusters(applicationId);
    await service.getCluster(applicationId, clusterId);
    await service.clusterHistory(applicationId, clusterId);
    await service.materialization(applicationId, clusterId);
    const serialized = JSON.stringify(audits);
    expect(audits).toHaveLength(6);
    expect(serialized).not.toContain(statement);
    expect(serialized).toContain(signalId);
  });

  it("refuses a missing application before persistence", async () => {
    const applications = {
      companyId: async () => null,
    } as unknown as ApplicationStore;
    const service = new SupportProductSignalService(
      applications,
      {
        proposeSignal: vi.fn(),
      } as unknown as PostgresSupportProductSignalStore,
      vi.fn() as AuditRecorder,
    );
    await expect(
      service.proposeSignal(
        applicationId,
        {
          locale: null,
          appVersion: null,
          releaseId: null,
          requestId,
          signalKind: "bug" as const,
          statement: "Calendar export fails after the latest update",
          sourceEvidenceIds: ["44444444-4444-4444-8444-444444444444"],
          confidence: 0.2,
          extractor: { kind: "human", id: "operator-1", revision: "1" },
          occurredAt: {
            start: "2026-09-01T00:00:00.000Z",
            end: "2026-09-02T00:00:00.000Z",
          },
        },
        "operator-1",
      ),
    ).rejects.toThrow(/application/i);
  });
});
