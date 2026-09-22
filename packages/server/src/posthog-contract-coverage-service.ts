import {
  ApplicationConfigurationSchema,
  PosthogEventFiringCoverageSchema,
  type PosthogContractCoverageReport,
} from "@lantern/contracts";
import {
  canonicalSha256,
  type PosthogCoverageApplication,
  type PosthogCoverageRun,
} from "@lantern/db";
import { z } from "zod";

const maxEvidenceRuns = 500;

const CoverageOutputSchema = z
  .object({
    eventSchemaSha256: z.string().regex(/^[a-f0-9]{64}$/),
    eventCoverage: z
      .union([
        z.object({
          status: z.enum(["complete", "incomplete"]),
          observedEvents: z.array(z.string()),
          unseenEvents: z.array(z.string()),
        }),
        z.object({ status: z.enum(["not_authorized", "unavailable"]) }),
      ])
      .optional(),
    eventFiring: PosthogEventFiringCoverageSchema.nullable().optional(),
  })
  .refine(
    (output) =>
      output.eventCoverage !== undefined || output.eventFiring != null,
  );
const RunInputSchema = z.object({
  freshnessHours: z.number().int().min(1).max(168).default(48),
});

export type PosthogContractCoverageReader = {
  getApplication(
    applicationId: string,
  ): Promise<PosthogCoverageApplication | null>;
  listCompletedRuns(
    applicationId: string,
    limit: number,
    eventSchemaSha256: string,
    events: readonly string[],
  ): Promise<PosthogCoverageRun[]>;
};

export class PosthogEventSchemaNotConfiguredError extends Error {
  override readonly name = "PosthogEventSchemaNotConfiguredError";
}

/** Derived operator view, not a new provider of truth or a mutation path. */
export class PosthogContractCoverageService {
  constructor(
    private readonly reader: PosthogContractCoverageReader,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async get(
    applicationId: string,
  ): Promise<PosthogContractCoverageReport | null> {
    const application = await this.reader.getApplication(applicationId);
    if (!application) return null;
    const configuration = ApplicationConfigurationSchema.safeParse(
      application.configuration,
    );
    const eventSchema = configuration.success
      ? configuration.data.analytics.posthogEventSchema
      : undefined;
    if (!eventSchema) {
      throw new PosthogEventSchemaNotConfiguredError(
        "Application has no valid PostHog event contract",
      );
    }
    const eventSchemaSha256 = canonicalSha256(eventSchema);
    const evaluatedAt = this.now();
    const latestClosedDay = new Date(
      Date.UTC(
        evaluatedAt.getUTCFullYear(),
        evaluatedAt.getUTCMonth(),
        evaluatedAt.getUTCDate() - 1,
      ),
    )
      .toISOString()
      .slice(0, 10);
    const rows = await this.reader.listCompletedRuns(
      applicationId,
      maxEvidenceRuns + 1,
      eventSchemaSha256,
      eventSchema.events,
    );
    const truncated = rows.length > maxEvidenceRuns;
    const currentRuns = rows.slice(0, maxEvidenceRuns).flatMap((row) => {
      const output = CoverageOutputSchema.safeParse(row.output);
      const input = RunInputSchema.safeParse(row.input);
      if (
        !output.success ||
        !input.success ||
        output.data.eventSchemaSha256 !== eventSchemaSha256
      )
        return [];
      return [
        {
          ...row,
          output: output.data,
          freshnessHours: input.data.freshnessHours,
        },
      ];
    });
    const catalogRun = currentRuns.find(
      (run) => run.output.eventCoverage !== undefined,
    );
    const catalogFresh = catalogRun
      ? evaluatedAt.getTime() - catalogRun.completedAt.getTime() >= 0 &&
        evaluatedAt.getTime() - catalogRun.completedAt.getTime() <=
          catalogRun.freshnessHours * 3_600_000
      : false;
    const coverage = catalogFresh
      ? catalogRun?.output.eventCoverage
      : undefined;
    const firingByEvent = new Map<string, (typeof currentRuns)[number]>();
    for (const row of currentRuns) {
      const event = row.output.eventFiring?.event;
      if (event && !firingByEvent.has(event)) firingByEvent.set(event, row);
    }
    const events = eventSchema.events.map((event) => {
      let catalog: PosthogContractCoverageReport["events"][number]["catalog"] =
        "unknown";
      if (
        coverage?.status === "complete" ||
        coverage?.status === "incomplete"
      ) {
        if (coverage.observedEvents.includes(event)) catalog = "present";
        else if (
          coverage.status === "complete" &&
          coverage.unseenEvents.includes(event)
        )
          catalog = "missing";
      }
      const row = firingByEvent.get(event);
      const firingEvidence = row?.output.eventFiring;
      let firing: PosthogContractCoverageReport["events"][number]["firing"] =
        "unmeasured";
      if (row && firingEvidence) {
        const fresh =
          firingEvidence.endDate === latestClosedDay &&
          row.completedAt.getTime() <= evaluatedAt.getTime() &&
          row.completedAt.getTime() + row.freshnessHours * 3_600_000 >=
            evaluatedAt.getTime();
        if (!fresh) firing = "stale";
        else if (firingEvidence.status === "no_data") firing = "no_data";
        else if (!firingEvidence.windowComplete) firing = "incomplete";
        else firing = firingEvidence.status;
      }
      return {
        event,
        catalog,
        firing,
        conflict: catalog === "missing" && firing === "observed",
        firingWindowEnd: firingEvidence?.endDate ?? null,
      };
    });
    const hasConflict = events.some((event) => event.conflict);
    const hasGap = events.some(
      (event) =>
        !event.conflict &&
        (event.catalog === "missing" || event.firing === "not_observed"),
    );
    const covered = events.every(
      (event) => event.catalog === "present" && event.firing === "observed",
    );
    let status: PosthogContractCoverageReport["status"] = "unknown";
    if (hasGap) status = "gaps";
    else if (!hasConflict && covered && !truncated) status = "covered";
    return {
      applicationId,
      eventSchemaVersion: eventSchema.version,
      eventSchemaSha256,
      evaluatedAt: evaluatedAt.toISOString(),
      latestClosedDay,
      status,
      truncated,
      events,
    };
  }
}
