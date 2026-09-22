import { canonicalSha256, type PosthogCoverageRun } from "@lantern/db";
import { describe, expect, it, vi } from "vitest";
import {
  PosthogContractCoverageService,
  PosthogEventSchemaNotConfiguredError,
  type PosthogContractCoverageReader,
} from "../src/posthog-contract-coverage-service.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const eventSchema = {
  version: "spore-events-v1",
  events: ["onboarding_completed", "session_started"],
};
const schemaHash = canonicalSha256(eventSchema);
const configuration = {
  productSummary: "Spore",
  analytics: { posthogEventSchema: eventSchema },
};
const now = new Date("2026-09-21T08:00:00.000Z");

function run(
  event: string | null,
  options: {
    completedAt?: string;
    endDate?: string;
    firingStatus?: "observed" | "not_observed" | "no_data" | "incomplete";
    windowComplete?: boolean;
    schemaSha256?: string;
    catalog?: unknown;
  } = {},
): PosthogCoverageRun {
  return {
    input: { freshnessHours: 48 },
    completedAt: new Date(options.completedAt ?? "2026-09-21T07:00:00.000Z"),
    output: {
      eventSchemaSha256: options.schemaSha256 ?? schemaHash,
      eventCoverage: options.catalog ?? {
        status: "complete",
        observedEvents: eventSchema.events,
        unseenEvents: [],
      },
      eventFiring: event
        ? {
            event,
            startDate: "2026-09-18",
            endDate: options.endDate ?? "2026-09-20",
            expectedDays: 3,
            measuredDays:
              options.firingStatus === "no_data"
                ? 0
                : options.windowComplete === false
                  ? 2
                  : 3,
            positiveDays:
              options.firingStatus === "not_observed" ||
              options.firingStatus === "no_data"
                ? 0
                : 1,
            totalCount:
              options.firingStatus === "no_data"
                ? null
                : options.firingStatus === "not_observed"
                  ? "0"
                  : "7",
            status: options.firingStatus ?? "observed",
            windowComplete:
              options.firingStatus === "no_data"
                ? false
                : (options.windowComplete ?? true),
          }
        : null,
    },
  };
}

function setup(
  rows: PosthogCoverageRun[],
  currentConfiguration: unknown = configuration,
) {
  const getApplication = vi.fn(
    async (): Promise<{
      configuration: unknown;
    } | null> => ({
      configuration: currentConfiguration,
    }),
  );
  const listCompletedRuns = vi.fn(async () => rows);
  const reader: PosthogContractCoverageReader = {
    getApplication,
    listCompletedRuns,
  };
  return {
    reader,
    getApplication,
    listCompletedRuns,
    service: new PosthogContractCoverageService(reader, () => now),
  };
}

describe("PostHog whole-contract coverage", () => {
  it("marks coverage only when all declared events have fresh full-window firing and catalog evidence", async () => {
    const withoutExplicitFreshness = run("onboarding_completed");
    withoutExplicitFreshness.input = {};
    const { getApplication, listCompletedRuns, service } = setup([
      withoutExplicitFreshness,
      run("session_started", { completedAt: "2026-09-21T06:00:00.000Z" }),
    ]);
    const report = await service.get(applicationId);
    expect(getApplication).toHaveBeenCalledWith(applicationId);
    expect(listCompletedRuns).toHaveBeenCalledWith(
      applicationId,
      501,
      schemaHash,
      eventSchema.events,
    );
    expect(report).toMatchObject({
      applicationId,
      eventSchemaVersion: "spore-events-v1",
      eventSchemaSha256: schemaHash,
      status: "covered",
      truncated: false,
      events: [
        {
          event: "onboarding_completed",
          catalog: "present",
          firing: "observed",
        },
        { event: "session_started", catalog: "present", firing: "observed" },
      ],
    });
  });

  it("separates actual gaps from missing, stale, and no-data evidence", async () => {
    const catalog = {
      status: "complete",
      observedEvents: ["onboarding_completed"],
      unseenEvents: ["session_started"],
    };
    const { service } = setup([
      run("onboarding_completed", { catalog, firingStatus: "no_data" }),
      run("session_started", { catalog, firingStatus: "not_observed" }),
    ]);
    const report = await service.get(applicationId);
    expect(report?.status).toBe("gaps");
    expect(report?.events).toEqual([
      expect.objectContaining({ catalog: "present", firing: "no_data" }),
      expect.objectContaining({ catalog: "missing", firing: "not_observed" }),
    ]);
    const stale = await setup([
      run("onboarding_completed", { endDate: "2026-09-19" }),
      run("session_started", { windowComplete: false }),
    ]).service.get(applicationId);
    expect(stale?.status).toBe("unknown");
    expect(stale?.events.map((event) => event.firing)).toEqual([
      "stale",
      "incomplete",
    ]);
  });

  it("uses the run's configured freshness for catalog evidence too", async () => {
    const report = await setup([
      run("onboarding_completed", {
        completedAt: "2026-09-20T07:00:00.000Z",
        endDate: "2026-09-19",
      }),
    ]).service.get(applicationId);
    expect(report?.events[0]).toMatchObject({
      catalog: "present",
      firing: "stale",
    });
  });

  it("does not treat old-schema output or contradictory catalog evidence as healthy", async () => {
    const { service } = setup([
      run("onboarding_completed", { schemaSha256: "a".repeat(64) }),
      run("session_started", {
        catalog: {
          status: "complete",
          observedEvents: ["onboarding_completed"],
          unseenEvents: ["session_started"],
        },
      }),
    ]);
    const report = await service.get(applicationId);
    expect(report?.status).toBe("unknown");
    expect(report?.events).toEqual([
      expect.objectContaining({ firing: "unmeasured" }),
      expect.objectContaining({
        catalog: "missing",
        firing: "observed",
        conflict: true,
      }),
    ]);
  });

  it("discards semantically inconsistent persisted firing evidence", async () => {
    const malformed = run("onboarding_completed");
    const output = malformed.output as Record<string, unknown>;
    malformed.output = {
      ...output,
      eventFiring: {
        ...(output.eventFiring as Record<string, unknown>),
        status: "no_data",
      },
    };
    const report = await setup([malformed, run("session_started")]).service.get(
      applicationId,
    );
    expect(report?.status).toBe("unknown");
    expect(report?.events[0]).toMatchObject({
      catalog: "present",
      firing: "unmeasured",
    });
  });

  it("never claims complete coverage from a truncated bounded scan", async () => {
    const rows = Array.from({ length: 501 }, (_, index) =>
      run(index % 2 ? "session_started" : "onboarding_completed"),
    );
    const report = await setup(rows).service.get(applicationId);
    expect(report).toMatchObject({ status: "unknown", truncated: true });
  });

  it("distinguishes absent applications from absent event contracts", async () => {
    const missing = setup([]);
    missing.getApplication.mockResolvedValue(null);
    await expect(missing.service.get(applicationId)).resolves.toBeNull();
    await expect(
      setup([], { productSummary: "Spore" }).service.get(applicationId),
    ).rejects.toBeInstanceOf(PosthogEventSchemaNotConfiguredError);
  });
});
