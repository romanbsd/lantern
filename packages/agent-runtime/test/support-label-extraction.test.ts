import { describe, expect, it, vi } from "vitest";
import type { Run } from "@lantern/company-model";
import { SupportProductSignalPolicyError } from "@lantern/core";
import type {
  ApplicationStore,
  PostgresSupportProductSignalStore,
} from "@lantern/db";
import { SupportProductSignalConflictError } from "@lantern/db";
import type { AuditRecorder, LanternLogger } from "@lantern/observability";
import {
  createSupportLabelExtractionHandler,
  extractSupportProductLabel,
} from "../src/support-label-extraction.js";

const applicationId = "51515151-5151-4151-8151-515151515151";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const evidenceId = "44444444-4444-4444-8444-444444444444";
const signalId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";

const signal = {
  id: signalId,
  canonicalSha256: "a".repeat(64),
  sourceEvidenceIds: [evidenceId],
  signalKind: "bug",
  extractor: { id: "support-label", revision: "support-label-v1" },
};

function ports() {
  const audits: Array<Record<string, unknown>> = [];
  const audit = (async (event: Record<string, unknown>) => {
    audits.push(event);
  }) as AuditRecorder;
  const extractLabel = vi.fn(async () => signal);
  const listLabelCandidates = vi.fn(async () => [
    { sourceEvidenceId: evidenceId, signalKind: "bug" as const },
    {
      sourceEvidenceId: "55555555-5555-4555-8555-555555555555",
      signalKind: "pain" as const,
    },
  ]);
  const logger = { warn: vi.fn() } as unknown as LanternLogger;
  return {
    audits,
    extractLabel,
    listLabelCandidates,
    logger,
    applications: {
      companyId: vi.fn(async () => companyId),
    } as unknown as ApplicationStore,
    signals: {
      extractLabel,
      listLabelCandidates,
    } as unknown as PostgresSupportProductSignalStore,
    audit,
  };
}

describe("support label extraction runtime", () => {
  it("preserves human actor and existing event metadata through the shared service", async () => {
    const p = ports();
    await extractSupportProductLabel(
      p,
      applicationId,
      { sourceEvidenceId: evidenceId, signalKind: "bug" },
      { kind: "human", id: "operator-1" },
    );
    expect(p.extractLabel).toHaveBeenCalledWith(
      applicationId,
      { sourceEvidenceId: evidenceId, signalKind: "bug" },
      "operator-1",
      undefined,
    );
    expect(p.audits[0]).toMatchObject({
      eventType: "support_product_signal.label_extracted",
      actor: { kind: "human", id: "operator-1" },
      metadata: { signalId, signalKind: "bug" },
    });
  });

  it("uses run-bound service attribution and retains partial work on cancellation", async () => {
    const p = ports();
    const progress = vi.fn(async () => {});
    const handler = createSupportLabelExtractionHandler(p);
    const result = await handler({
      run: {
        id: runId,
        companyId,
        applicationId,
        capability: "support.product_signals.extract_labels",
        input: { endpointId: "33333333-3333-4333-8333-333333333333", limit: 2 },
      } as unknown as Run,
      progress,
      isCancellationRequested: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
    });
    expect(result).toMatchObject({
      signalIds: [signalId],
      candidateCount: 2,
      processedCount: 1,
      refusedCount: 0,
      stoppedReason: "cancelled",
    });
    expect(p.extractLabel).toHaveBeenCalledOnce();
    expect(p.audits[0]).toMatchObject({
      runId,
      actor: { kind: "service", id: `support-label-extractor:${runId}` },
    });
    expect(progress).toHaveBeenCalledOnce();
  });

  it("counts known conflicts, logs them, and continues to later candidates", async () => {
    const p = ports();
    p.extractLabel
      .mockRejectedValueOnce(
        new SupportProductSignalConflictError("case conflict"),
      )
      .mockResolvedValueOnce(signal);
    const handler = createSupportLabelExtractionHandler(p);
    const result = await handler({
      run: {
        id: runId,
        companyId,
        applicationId,
        capability: "support.product_signals.extract_labels",
        input: { endpointId: "33333333-3333-4333-8333-333333333333", limit: 2 },
      } as unknown as Run,
      progress: vi.fn(async () => {}),
      isCancellationRequested: vi.fn(async () => false),
    });
    expect(result).toMatchObject({
      processedCount: 1,
      refusedCount: 1,
      stoppedReason: null,
    });
    expect(p.logger.warn).toHaveBeenCalledOnce();
  });

  it("counts a source invalidated after selection and continues", async () => {
    const p = ports();
    p.extractLabel
      .mockRejectedValueOnce(
        new SupportProductSignalPolicyError(
          "invalidated_evidence",
          "source was privacy-invalidated after selection",
        ),
      )
      .mockResolvedValueOnce(signal);
    const result = await createSupportLabelExtractionHandler(p)({
      run: {
        id: runId,
        companyId,
        applicationId,
        capability: "support.product_signals.extract_labels",
        input: { endpointId: "33333333-3333-4333-8333-333333333333", limit: 2 },
      } as unknown as Run,
      progress: vi.fn(async () => {}),
      isCancellationRequested: vi.fn(async () => false),
    });
    expect(result).toMatchObject({
      processedCount: 1,
      refusedCount: 1,
      stoppedReason: null,
    });
    expect(p.logger.warn).toHaveBeenCalledOnce();
  });

  it.each([
    "support_label_platform_stopped",
    "support_label_capability_killed",
  ] as const)("warns and stops selection when %s is active", async (code) => {
    const p = ports();
    p.listLabelCandidates.mockRejectedValue(
      new SupportProductSignalPolicyError(code, code),
    );
    const result = await createSupportLabelExtractionHandler(p)({
      run: {
        id: runId,
        companyId,
        applicationId,
        capability: "support.product_signals.extract_labels",
        input: { endpointId: "33333333-3333-4333-8333-333333333333" },
      } as unknown as Run,
      progress: vi.fn(async () => {}),
      isCancellationRequested: vi.fn(async () => false),
    });
    expect(result).toMatchObject({
      candidateCount: 0,
      stoppedReason: code.endsWith("stopped")
        ? "platform_stopped"
        : "capability_killed",
    });
    expect(p.logger.warn).toHaveBeenCalledOnce();
  });

  it("retains completed candidate output when a safety stop occurs mid-loop", async () => {
    const p = ports();
    p.extractLabel
      .mockResolvedValueOnce(signal)
      .mockRejectedValueOnce(
        new SupportProductSignalPolicyError(
          "support_label_platform_stopped",
          "stopped",
        ),
      );
    const result = await createSupportLabelExtractionHandler(p)({
      run: {
        id: runId,
        companyId,
        applicationId,
        capability: "support.product_signals.extract_labels",
        input: { endpointId: "33333333-3333-4333-8333-333333333333", limit: 2 },
      } as unknown as Run,
      progress: vi.fn(async () => {}),
      isCancellationRequested: vi.fn(async () => false),
    });
    expect(result).toMatchObject({
      signalIds: [signalId],
      processedCount: 1,
      stoppedReason: "platform_stopped",
    });
  });

  it("propagates unexpected persistence failures instead of counting refusals", async () => {
    const p = ports();
    p.extractLabel.mockRejectedValue(new Error("database unavailable"));
    await expect(
      createSupportLabelExtractionHandler(p)({
        run: {
          id: runId,
          companyId,
          applicationId,
          capability: "support.product_signals.extract_labels",
          input: { endpointId: "33333333-3333-4333-8333-333333333333" },
        } as unknown as Run,
        progress: vi.fn(async () => {}),
        isCancellationRequested: vi.fn(async () => false),
      }),
    ).rejects.toThrow("database unavailable");
  });

  it("checks run scope before selecting candidates", async () => {
    const p = ports();
    p.applications.companyId = vi.fn(
      async () => "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    );
    const handler = createSupportLabelExtractionHandler(p);
    await expect(
      handler({
        run: {
          id: runId,
          companyId,
          applicationId,
          capability: "support.product_signals.extract_labels",
          input: { endpointId: "33333333-3333-4333-8333-333333333333" },
        } as unknown as Run,
        progress: vi.fn(async () => {}),
        isCancellationRequested: vi.fn(async () => false),
      }),
    ).rejects.toThrow(/scope/i);
    expect(p.listLabelCandidates).not.toHaveBeenCalled();
  });
});
