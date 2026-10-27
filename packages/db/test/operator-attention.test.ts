import { describe, expect, it } from "vitest";
import {
  deriveAttention,
  deriveRunFailureHistory,
  type AttentionApplication,
  type AttentionSources,
} from "../src/operator-attention.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const generatedAt = "2026-09-07T12:00:00.000Z";

describe("deriveAttention", () => {
  it("surfaces one stable application-scoped attention item for mission input requests", () => {
    const input = sources({
      applications: [
        application({
          missionInput: {
            missionId: "mission-1",
            count: 3,
            assessedAt: generatedAt,
          },
        }),
      ],
    });
    const request = deriveAttention(input).find(
      (item) => item.kind === "mission_input",
    );
    expect(request).toMatchObject({
      id: `mission-input:${applicationId}:mission-1`,
      applicationId,
      title: "Growth mission needs your input (3 requests)",
      href: `/applications/${applicationId}`,
      occurredAt: generatedAt,
    });
    input.applications[0]!.missionInput!.count = 0;
    expect(
      deriveAttention(input).some((item) => item.kind === "mission_input"),
    ).toBe(false);
  });
  it("keeps terminal run history separate and never re-dates it after successful activity", () => {
    const input = sources({
      applications: [
        application({
          work: { ...application().work, failedRuns: 2 },
          lastFailedRunAt: "2026-09-06T08:00:00.000Z",
          lastFailedRunId: "old-run",
          lastActivityAt: generatedAt,
        }),
      ],
    });
    expect(
      deriveAttention(input).some((item) => item.kind === "failed_work"),
    ).toBe(false);
    expect(deriveRunFailureHistory(input)).toEqual([
      {
        applicationId,
        applicationName: "Spore",
        count: 2,
        lastFailedAt: "2026-09-06T08:00:00.000Z",
        lastFailedRunId: "old-run",
      },
    ]);
    input.applications[0]!.lastFailedRunAt = null;
    expect(deriveRunFailureHistory(input)[0]?.lastFailedAt).toBeNull();
  });

  it("still surfaces failed and reconciling external actions", () => {
    const items = deriveAttention(
      sources({
        applications: [
          application({
            work: {
              ...application().work,
              failedRuns: 2,
              failedActions: 1,
              reconcilingActions: 1,
            },
          }),
        ],
      }),
    );
    expect(items.find((item) => item.kind === "failed_work")?.title).toContain(
      "1 failed action",
    );
    expect(
      items.find((item) => item.kind === "failed_work")?.title,
    ).not.toContain("failed run");
  });
  it("derives every actionable kind with deterministic destinations", () => {
    const items = deriveAttention(
      sources({
        applications: [
          application({
            onboardingState: "valid",
            work: {
              ...application().work,
              failedRuns: 1,
              failedActions: 1,
            },
            measurement: {
              ...application().measurement,
              collections: [
                collection("healthy", "healthy-stream"),
                collection("stale", "stale-stream"),
              ],
            },
          }),
        ],
        pendingApprovals: [
          {
            kind: "external_action",
            approvalId: "approval-1",
            actionId: "action-1",
            applicationId,
            applicationName: "Spore",
            subject: "publisher.write",
            risk: "2",
            requestedAt: "2026-09-07T11:00:00.000Z",
            requestSha256: "a".repeat(64),
            previewDiff: null,
            githubIssuePreviewState: null,
          },
        ],
        operationalAlerts: [
          alert({ severity: "critical" }),
          alert({ id: "warning-alert", severity: "warning" }),
        ],
        campaigns: [
          {
            id: "campaign-1",
            applicationId,
            name: "Launch",
            updatedAt: "2026-09-07T09:00:00.000Z",
            deliverables: [
              {
                id: "deliverable-1",
                name: "Store creative",
                updatedAt: "2026-09-07T09:30:00.000Z",
                readiness: { state: "blocked" },
              },
            ],
          },
        ],
        storeListingProposals: [
          proposal("current", "proposal-current"),
          proposal("stale", "proposal-stale"),
        ],
        productFeedback: [feedback()],
        deadLetteredProjections: [
          {
            applicationId,
            applicationName: "Spore",
            count: 2,
            occurredAt: "2026-09-07T08:00:00.000Z",
          },
        ],
      }),
    );

    expect(new Set(items.map((item) => item.kind))).toEqual(
      new Set([
        "approval",
        "alert",
        "collection",
        "failed_work",
        "blocked_deliverable",
        "listing_proposal",
        "stale_listing_proposal",
        "dead_letter",
        "ready_to_activate",
        "product_feedback",
      ]),
    );
    expect(items.find((item) => item.kind === "approval")?.href).toBe(
      "/approvals",
    );
    expect(items.find((item) => item.kind === "collection")?.href).toBe(
      `/applications/${applicationId}/measurement`,
    );
    expect(
      items.find((item) => item.kind === "blocked_deliverable")?.href,
    ).toBe(`/applications/${applicationId}/campaigns`);
    expect(items.find((item) => item.kind === "listing_proposal")?.href).toBe(
      `/applications/${applicationId}/listing`,
    );
    expect(items.find((item) => item.kind === "ready_to_activate")?.href).toBe(
      `/applications/${applicationId}/setup?section=profile`,
    );
    expect(items.find((item) => item.kind === "product_feedback")?.href).toBe(
      `/applications/${applicationId}/learning`,
    );
    expect(items.some((item) => item.id === "alert:warning-alert")).toBe(false);
    expect(items.some((item) => item.id.includes("healthy-stream"))).toBe(
      false,
    );
  });

  it("sorts severity before recency and uses a stable id tie-breaker", () => {
    const items = deriveAttention(
      sources({
        operationalAlerts: [
          alert({
            id: "older-critical",
            severity: "critical",
            lastSeenAt: "2026-09-01T00:00:00.000Z",
          }),
          alert({
            id: "newer-error",
            severity: "error",
            lastSeenAt: "2026-09-07T00:00:00.000Z",
          }),
        ],
      }),
    );

    expect(items.map((item) => item.id)).toEqual([
      "alert:older-critical",
      "alert:newer-error",
    ]);
  });

  it("includes active new and high-priority considering feedback once", () => {
    const items = deriveAttention(
      sources({
        productFeedback: [
          feedback({ id: "new", status: "new", priority: "urgent" }),
          feedback({ id: "new", status: "new", priority: "urgent" }),
          feedback({
            id: "considering",
            status: "considering",
            priority: "high",
          }),
          feedback({ id: "resolved", status: "resolved" }),
          feedback({ id: "planned", status: "planned", priority: "urgent" }),
          feedback({ id: "redacted", lifecycle: "redacted" }),
          feedback({ id: "deleted", lifecycle: "deleted" }),
        ],
      }),
    );

    expect(
      items
        .filter((item) => item.kind === "product_feedback")
        .map((item) => item.id),
    ).toEqual(["product-feedback:new", "product-feedback:considering"]);
  });

  it("routes fleet-scoped errors to Agents without inventing an application", () => {
    const item = deriveAttention(
      sources({
        operationalAlerts: [
          alert({
            id: "fleet-alert",
            applicationId: null,
            applicationName: null,
          }),
        ],
      }),
    )[0];

    expect(item).toMatchObject({
      applicationId: null,
      applicationName: "Agent fleet",
      href: "/agents",
    });
  });

  it("rejects a source that references an unknown application", () => {
    expect(() =>
      deriveAttention(
        sources({
          productFeedback: [feedback({ applicationId: "unknown" })],
        }),
      ),
    ).toThrow("Attention source references unknown application unknown");
  });
});

function sources(overrides: Partial<AttentionSources> = {}): AttentionSources {
  return {
    generatedAt,
    applications: [application()],
    pendingApprovals: [],
    operationalAlerts: [],
    campaigns: [],
    storeListingProposals: [],
    productFeedback: [],
    deadLetteredProjections: [],
    ...overrides,
  };
}

function application(
  overrides: Partial<AttentionApplication> = {},
): AttentionApplication {
  return {
    id: applicationId,
    slug: "spore",
    name: "Spore",
    onboardingState: "active",
    monthlyLimitMicros: "10000000",
    spentMicros: "1500000",
    reservedMicros: "250000",
    work: {
      queuedRuns: 0,
      activeRuns: 0,
      failedRuns: 0,
      pendingApprovals: 0,
      executingActions: 0,
      reconcilingActions: 0,
      failedActions: 0,
    },
    measurement: {
      rawArtifacts: 0,
      series: 0,
      observations: 0,
      collections: [],
    },
    lifecycle: {
      observations: 0,
      opportunities: 0,
      hypotheses: 0,
      experiments: { draft: 0, running: 0, concluded: 0 },
      latestLearning: null,
    },
    lastActivityAt: "2026-09-07T10:00:00.000Z",
    ...overrides,
  };
}

function collection(
  status: "never" | "healthy" | "stale" | "failed",
  stream: string,
) {
  return {
    provider: "fixture-provider",
    stream,
    status,
    watermarkAt: null,
    lastAttemptAt: "2026-09-07T10:30:00.000Z",
    lastSuccessAt: status === "healthy" ? generatedAt : null,
    freshUntil: status === "healthy" ? generatedAt : null,
    errorCode: null,
    errorMessage: null,
  };
}

function alert(
  overrides: Partial<AttentionSources["operationalAlerts"][number]> = {},
): AttentionSources["operationalAlerts"][number] {
  return {
    id: "alert-1",
    fingerprint: "alert-1",
    kind: "agent_run.permanent_failure",
    severity: "error",
    message: "Provider failed permanently",
    applicationId,
    applicationName: "Spore",
    runId: null,
    occurrenceCount: 1,
    firstSeenAt: "2026-09-07T10:00:00.000Z",
    lastSeenAt: "2026-09-07T10:00:00.000Z",
    ...overrides,
  };
}

function proposal(
  status: "current" | "stale",
  id: string,
): AttentionSources["storeListingProposals"][number] {
  return {
    id,
    applicationId,
    platform: "google_play",
    status,
    createdAt: "2026-09-07T09:00:00.000Z",
  };
}

function feedback(
  overrides: Partial<AttentionSources["productFeedback"][number]> = {},
): AttentionSources["productFeedback"][number] {
  return {
    id: "feedback-1",
    applicationId,
    category: "bug_report",
    status: "new",
    priority: "normal",
    lifecycle: "active",
    occurredAt: "2026-09-07T09:00:00.000Z",
    updatedAt: "2026-09-07T09:00:00.000Z",
    ...overrides,
  };
}
