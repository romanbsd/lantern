import { describe, expect, it } from "vitest";
import { PayloadOperatorCommandSchema } from "../src/operator.js";
import {
  SupportProductClusterProposeInputSchema,
  SupportProductSignalDispositionInputSchema,
  SupportProductSignalProposeInputSchema,
  SupportProductSignalExtractLabelInputSchema,
  SupportProductSignalExtractLabelsInputSchema,
  SupportProductSignalExtractLabelsOutputSchema,
  SupportProductSignalStatusSchema,
  SupportRoadmapLineageSchema,
} from "../src/support-product-signals.js";

const evidenceId = "11111111-1111-4111-8111-111111111111";
const requestId = "22222222-2222-4222-8222-222222222222";

function proposal(overrides: Record<string, unknown> = {}) {
  return {
    requestId,
    signalKind: "bug",
    statement: "Calendar export fails after the latest update",
    sourceEvidenceIds: [evidenceId],
    confidence: 0.5,
    extractor: { kind: "human", id: "operator-1", revision: "1" },
    occurredAt: {
      start: "2026-09-01T00:00:00.000Z",
      end: "2026-09-02T00:00:00.000Z",
    },
    ...overrides,
  };
}

describe("support product signal contracts", () => {
  it("requires a scoped application, UUID retry identity, and strict bounded queue input", () => {
    const command = {
      type: "support_product_signal.extraction.queue",
      applicationId: "51515151-5151-4151-8151-515151515151",
      requestId,
      input: { endpointId: evidenceId },
    };
    expect(PayloadOperatorCommandSchema.parse(command)).toMatchObject({
      ...command,
      input: { endpointId: evidenceId, limit: 10 },
    });
    for (const invalid of [
      { ...command, requestId: "not-a-uuid" },
      { ...command, input: { endpointId: evidenceId, actorId: "forged" } },
      { ...command, input: { endpointId: evidenceId, limit: 26 } },
    ])
      expect(PayloadOperatorCommandSchema.safeParse(invalid).success).toBe(
        false,
      );
  });

  it("strictly bounds queued endpoint label extraction", () => {
    const endpointId = "51515151-5151-4151-8151-515151515151";
    expect(
      SupportProductSignalExtractLabelsInputSchema.parse({ endpointId }),
    ).toEqual({
      endpointId,
      limit: 10,
    });
    for (const limit of [0, 26, 1.5]) {
      expect(
        SupportProductSignalExtractLabelsInputSchema.safeParse({
          endpointId,
          limit,
        }).success,
      ).toBe(false);
    }
    expect(
      SupportProductSignalExtractLabelsInputSchema.safeParse({
        endpointId,
        actorId: "operator-override",
      }).success,
    ).toBe(false);
    expect(
      SupportProductSignalExtractLabelsOutputSchema.parse({
        signalIds: [],
        candidateCount: 0,
        processedCount: 0,
        refusedCount: 0,
        stoppedReason: null,
      }).stoppedReason,
    ).toBeNull();
  });

  it("accepts only scoped source id and allowlisted signal kind for label extraction", () => {
    const input = { sourceEvidenceId: evidenceId, signalKind: "bug" };
    expect(SupportProductSignalExtractLabelInputSchema.parse(input)).toEqual(
      input,
    );
    expect(
      SupportProductSignalExtractLabelInputSchema.safeParse({
        ...input,
        label: "chatwoot:product-bug",
      }).success,
    ).toBe(false);
    expect(
      SupportProductSignalExtractLabelInputSchema.safeParse({
        ...input,
        signalKind: "language",
      }).success,
    ).toBe(false);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "support_product_signal.extract_label",
        applicationId: "51515151-5151-4151-8151-515151515151",
        input,
      }).success,
    ).toBe(true);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "support_product_signal.extract_label",
        applicationId: "51515151-5151-4151-8151-515151515151",
        input: { ...input, statement: "caller supplied" },
      }).success,
    ).toBe(false);
  });

  it("bounds roadmap lineage and requires unavailable projections to carry no source IDs", () => {
    const lineage = {
      status: "available" as const,
      materializationId: requestId,
      feedbackId: evidenceId,
      clusterId: "33333333-3333-4333-8333-333333333333",
      recordedClusterVersion: 3,
      currentClusterVersion: 4,
      signalIds: ["44444444-4444-4444-8444-444444444444"],
      sourceEvidenceIds: [evidenceId],
    };
    expect(SupportRoadmapLineageSchema.parse(lineage)).toEqual(lineage);
    expect(
      SupportRoadmapLineageSchema.safeParse({
        ...lineage,
        clusterSummary: "untrusted source text",
      }).success,
    ).toBe(false);
    expect(
      SupportRoadmapLineageSchema.safeParse({
        status: "unavailable",
        materializationId: requestId,
        feedbackId: evidenceId,
        clusterId: lineage.clusterId,
        recordedClusterVersion: 3,
        currentClusterVersion: 5,
        reason: "cluster_changed",
        signalIds: [lineage.signalIds[0]],
        sourceEvidenceIds: [],
      }).success,
    ).toBe(false);
  });

  it("normalizes available lineage IDs and requires lowercase UUID order without duplicates", () => {
    const signalId = "a1111111-1111-4111-8111-111111111111";
    const laterSignalId = "b2222222-2222-4222-8222-222222222222";
    const sourceEvidenceId = "c3333333-3333-4333-8333-333333333333";
    const laterSourceEvidenceId = "d4444444-4444-4444-8444-444444444444";
    const available = {
      status: "available" as const,
      materializationId: requestId,
      feedbackId: sourceEvidenceId,
      clusterId: "33333333-3333-4333-8333-333333333333",
      recordedClusterVersion: 3,
      currentClusterVersion: 4,
      signalIds: [signalId.toUpperCase(), laterSignalId.toUpperCase()],
      sourceEvidenceIds: [
        sourceEvidenceId.toUpperCase(),
        laterSourceEvidenceId.toUpperCase(),
      ],
    };

    expect(SupportRoadmapLineageSchema.parse(available)).toMatchObject({
      signalIds: [signalId, laterSignalId],
      sourceEvidenceIds: [sourceEvidenceId, laterSourceEvidenceId],
    });

    for (const [field, invalidIds] of [
      ["signalIds", [signalId, signalId]],
      ["signalIds", [laterSignalId, signalId]],
      ["signalIds", [signalId.toUpperCase(), signalId]],
      ["sourceEvidenceIds", [sourceEvidenceId, sourceEvidenceId]],
      ["sourceEvidenceIds", [laterSourceEvidenceId, sourceEvidenceId]],
      ["sourceEvidenceIds", [sourceEvidenceId.toUpperCase(), sourceEvidenceId]],
    ] as const) {
      const result = SupportRoadmapLineageSchema.safeParse({
        ...available,
        [field]: invalidIds,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.some(
            (issue) => issue.path[0] === field && issue.path.length === 2,
          ),
        ).toBe(true);
      }
    }
  });

  it.each([3, 2, 5])(
    "rejects available lineage current version %s when it is not the exact successor",
    (currentClusterVersion) => {
      const result = SupportRoadmapLineageSchema.safeParse({
        status: "available",
        materializationId: requestId,
        feedbackId: evidenceId,
        clusterId: "33333333-3333-4333-8333-333333333333",
        recordedClusterVersion: 3,
        currentClusterVersion,
        signalIds: ["44444444-4444-4444-8444-444444444444"],
        sourceEvidenceIds: [evidenceId],
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.some(
            (issue) => issue.path.join(".") === "currentClusterVersion",
          ),
        ).toBe(true);
      }
    },
  );

  it("allows the highest safe lineage successor and reports overflow on its field", () => {
    const maximum = Number.MAX_SAFE_INTEGER;
    const lineage = {
      status: "available" as const,
      materializationId: requestId,
      feedbackId: evidenceId,
      clusterId: "33333333-3333-4333-8333-333333333333",
      recordedClusterVersion: maximum - 1,
      currentClusterVersion: maximum,
      signalIds: ["44444444-4444-4444-8444-444444444444"],
      sourceEvidenceIds: [evidenceId],
    };

    expect(SupportRoadmapLineageSchema.parse(lineage)).toEqual(lineage);

    const recordedOverflow = SupportRoadmapLineageSchema.safeParse({
      ...lineage,
      recordedClusterVersion: maximum,
    });
    expect(recordedOverflow.success).toBe(false);
    if (!recordedOverflow.success)
      expect(
        recordedOverflow.error.issues.some(
          (issue) => issue.path.join(".") === "recordedClusterVersion",
        ),
      ).toBe(true);

    const currentOverflow = SupportRoadmapLineageSchema.safeParse({
      ...lineage,
      currentClusterVersion: maximum + 1,
    });
    expect(currentOverflow.success).toBe(false);
    if (!currentOverflow.success)
      expect(
        currentOverflow.error.issues.some(
          (issue) => issue.path.join(".") === "currentClusterVersion",
        ),
      ).toBe(true);
  });

  it("limits ambiguous receipt lineage to its optional feedback id", () => {
    const ambiguous = {
      status: "unavailable" as const,
      materializationId: null,
      feedbackId: null,
      clusterId: null,
      recordedClusterVersion: null,
      currentClusterVersion: null,
      reason: "ambiguous_receipt" as const,
      signalIds: [],
      sourceEvidenceIds: [],
    };
    expect(SupportRoadmapLineageSchema.parse(ambiguous)).toEqual(ambiguous);
    expect(
      SupportRoadmapLineageSchema.parse({
        ...ambiguous,
        feedbackId: evidenceId,
      }),
    ).toMatchObject({ feedbackId: evidenceId, reason: "ambiguous_receipt" });

    for (const field of [
      "materializationId",
      "clusterId",
      "recordedClusterVersion",
      "currentClusterVersion",
    ] as const) {
      const result = SupportRoadmapLineageSchema.safeParse({
        ...ambiguous,
        [field]: field.endsWith("Version") ? 3 : requestId,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.some((issue) => issue.path.join(".") === field),
        ).toBe(true);
      }
    }

    expect(
      SupportRoadmapLineageSchema.parse({
        ...ambiguous,
        materializationId: requestId,
        clusterId: "33333333-3333-4333-8333-333333333333",
        recordedClusterVersion: 3,
        currentClusterVersion: 5,
        reason: "cluster_changed",
      }),
    ).toMatchObject({ reason: "cluster_changed" });
  });

  it.each([
    "ambiguous_receipt",
    "feedback_mismatch",
    "cluster_changed",
    "member_invalid",
    "member_limit_exceeded",
    "source_unavailable",
    "source_limit_exceeded",
  ] as const)(
    "retains unavailable lineage without IDs or versions for %s",
    (reason) => {
      expect(
        SupportRoadmapLineageSchema.parse({
          status: "unavailable",
          materializationId: null,
          feedbackId: null,
          clusterId: null,
          recordedClusterVersion: null,
          currentClusterVersion: null,
          reason,
          signalIds: [],
          sourceEvidenceIds: [],
        }),
      ).toMatchObject({ status: "unavailable", reason });
    },
  );

  it("rejects unknown fields and empty or duplicate evidence ids", () => {
    expect(
      SupportProductSignalProposeInputSchema.safeParse({
        ...proposal(),
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ sourceEvidenceIds: [] }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ sourceEvidenceIds: [evidenceId, evidenceId] }),
      ).success,
    ).toBe(false);
  });

  it("rejects unknown kinds, invalid confidence, inverted ranges, and oversized statements", () => {
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ signalKind: "vote" }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalStatusSchema.safeParse("corrected").success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ confidence: 1.1 }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({
          occurredAt: {
            start: "2026-09-02T00:00:00.000Z",
            end: "2026-09-01T00:00:00.000Z",
          },
        }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ statement: "x".repeat(501) }),
      ).success,
    ).toBe(false);
  });

  it("rejects extractor identities that can carry email or an empty revision", () => {
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({
          extractor: { kind: "agent", id: "user@example.com", revision: "1" },
        }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({
          extractor: { kind: "deterministic", id: "rules", revision: "" },
        }),
      ).success,
    ).toBe(false);
  });

  it("rejects customer text in the statement and in disposition reasons", () => {
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ statement: "Mail user@example.com about the crash" }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ statement: "Call +1 415 555 1212 about the crash" }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ statement: "Export fails since 2026-09-24" }),
      ).success,
    ).toBe(true);
    expect(
      SupportProductSignalDispositionInputSchema.safeParse({
        requestId,
        expectedVersion: 1,
        status: "validated",
        reason: "token=sk_live_abc123456789 is not a reason",
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate cluster members", () => {
    const signalId = "33333333-3333-4333-8333-333333333333";
    expect(
      SupportProductClusterProposeInputSchema.safeParse({
        requestId,
        signalKind: "bug",
        title: "Export crash",
        summary: "Calendar export fails after update",
        memberSignalIds: [signalId, signalId],
        extractor: { kind: "human", id: "operator-1", revision: "1" },
      }).success,
    ).toBe(false);
  });

  it("parses the six operator commands and rejects an unknown key", () => {
    const applicationId = "51515151-5151-4151-8151-515151515151";
    const signalId = "33333333-3333-4333-8333-333333333333";
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "support_product_signal.propose",
        applicationId,
        input: proposal(),
      }).success,
    ).toBe(true);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "support_product_signal.disposition",
        applicationId,
        signalId,
        input: {
          requestId,
          expectedVersion: 1,
          status: "validated",
          reason: "Confirmed",
        },
      }).success,
    ).toBe(true);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "support_product_signal.propose",
        applicationId,
        input: proposal(),
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "support_product_signal.disposition",
        applicationId,
        signalId: "not-a-uuid",
        input: {
          requestId,
          expectedVersion: 1,
          status: "rejected",
          reason: "Not a product issue",
        },
      }).success,
    ).toBe(false);
  });
});
