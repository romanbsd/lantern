import {
  CompanySchemaId,
  companySchemaDocument,
  type Run,
} from "@lantern/company-model";
import {
  GrowthMissionInputSchema,
  growthMissionCapability,
  publicPlayEvidenceCapability,
  type GrowthMissionStatus,
  type GrowthMissionRequest,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresPlatformEmergencyStopStore,
  PostgresRunStore,
  PostgresIntegrationConnectionStore,
  PostgresStoreListingStore,
  type DatabaseClient,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { z } from "zod";
import {
  loadApplicationExecutionState,
  type ApplicationExecutionState,
} from "./application-execution-state.js";
import { schemaHash, type AgentRunCoordinator } from "./coordinator.js";
import { NonRetryableAgentError } from "./execution-error.js";
import { planGrowthMissionPrerequisites } from "./growth-mission-readiness.js";
import {
  prepareGrowthMissionExperiment,
  type MissionPreparation,
} from "./growth-mission-experiment.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

type MissionRuns = Pick<
  PostgresRunStore,
  "listMissionRuns" | "getByIdempotency"
>;
type Measurements = { count: number; signature: string };
const active = new Set<Run["status"]>(["queued", "running", "waiting"]);
const dayMs = 86_400_000;

export function createGrowthMissionHandler(deps: {
  runs: MissionRuns;
  coordinator: Pick<AgentRunCoordinator, "create">;
  loadApplication: (id: string) => Promise<ApplicationExecutionState | null>;
  measurements: (id: string) => Promise<Measurements>;
  readiness?: (
    app: ApplicationExecutionState,
  ) => Promise<ReturnType<typeof planGrowthMissionPrerequisites>>;
  prepareExperiment?: (
    app: ApplicationExecutionState,
    missionId: string,
    research: Run,
  ) => Promise<MissionPreparation>;
  isStopped: () => Promise<boolean>;
  logger: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  return async ({ run, isCancellationRequested }) => {
    const input = GrowthMissionInputSchema.parse(run.input);
    const now = (deps.now ?? (() => new Date()))();
    const interval = input.intervalDays * dayMs;
    const start = Date.parse(input.startedAt);
    if (start > now.getTime())
      throw new NonRetryableAgentError("Mission has not started");
    const cycle = Math.floor((now.getTime() - start) / interval);
    const nextObservationAt = new Date(
      start + (cycle + 1) * interval,
    ).toISOString();
    let requests: GrowthMissionRequest[] = [];
    let listingProposalId: string | null = null;
    let experimentId: string | null = null;
    const result = (
      state: GrowthMissionStatus["state"],
      summary: string,
      runIds: string[] = [],
      blockers: string[] = [],
    ): GrowthMissionStatus => ({
      missionId: input.missionId,
      cycle,
      state,
      summary,
      runIds,
      blockers,
      nextObservationAt,
      requests,
      listingProposalId,
      experimentId,
    });
    const app = await deps.loadApplication(run.applicationId);
    if (app?.companyId !== run.companyId)
      throw new NonRetryableAgentError("Mission application scope mismatch");
    if (
      app.status !== "active" ||
      (await deps.isStopped()) ||
      (await isCancellationRequested())
    ) {
      return result(
        "paused",
        "Application or platform is paused; no new work admitted.",
      );
    }
    if (!app.configuration.stores.googlePlayPackage)
      return result("blocked", "Configure the production Google Play package.");
    const history = await deps.runs.listMissionRuns(
      run.applicationId,
      input.missionId,
    );
    if (
      history.some(
        (child) =>
          child.applicationId !== run.applicationId ||
          child.companyId !== run.companyId,
      )
    ) {
      throw new NonRetryableAgentError("Mission child scope mismatch");
    }
    const readiness = await deps.readiness?.(app);
    requests = readiness?.requests ?? [];
    const failed = history.find(
      (child) => !active.has(child.status) && child.status !== "completed",
    );
    if (failed) {
      requests = [
        ...requests,
        {
          key: "stage_failure",
          action: "run",
          question: "Inspect the failed mission stage before retrying it.",
          reason:
            "The provider outcome may be uncertain; the mission will not automatically replay failed work.",
        },
      ];
      return result(
        "blocked",
        "A mission stage failed or was cancelled. Inspect the saved run before any retry.",
        [failed.id],
      );
    }
    const inFlight = history.find((child) => active.has(child.status));
    if (inFlight)
      return result(
        inFlight.status === "waiting"
          ? "blocked"
          : stageState(inFlight.capability),
        inFlight.status === "waiting"
          ? "A mission stage needs input; no duplicate work will be started."
          : "Waiting for the persisted stage to finish.",
        [inFlight.id],
      );
    const prefix = `mission:${input.missionId}:${String(cycle)}`;
    const collection = await deps.runs.getByIdempotency(
      run.applicationId,
      publicPlayEvidenceCapability,
      `${prefix}:collect`,
    );
    const scopeCheck = (child: Run | null) => {
      if (
        child &&
        (child.applicationId !== run.applicationId ||
          child.companyId !== run.companyId)
      ) {
        throw new NonRetryableAgentError("Mission child scope mismatch");
      }
    };
    scopeCheck(collection);
    const enqueue = async (
      stage: string,
      capability: string,
      role: string,
      task: Record<string, unknown>,
    ) => {
      if (await isCancellationRequested())
        return result("paused", "Mission tick cancelled before dispatch.");
      const child = await deps.coordinator.create({
        companyId: run.companyId,
        applicationId: run.applicationId,
        role,
        capability,
        input: { ...task, missionId: input.missionId, cycle },
        recipient: "worker",
        requestedBy: { kind: "service", id: "growth-mission" },
        idempotencyKey: `${prefix}:${stage}`,
        schemaRef: CompanySchemaId,
        schemaHash: schemaHash(companySchemaDocument()),
        parentRunId: null,
        traceId: input.missionId,
        correlationId: input.missionId,
        causationId: input.missionId,
        deadline: null,
      });
      deps.logger.info(
        {
          eventType: "growth_mission.stage_admitted",
          applicationId: run.applicationId,
          companyId: run.companyId,
          runId: child.id,
          missionId: input.missionId,
          stage,
          cycle,
        },
        "Growth mission stage admitted",
      );
      return result(
        stageState(capability),
        "Stage queued with stable retry identity.",
        [child.id],
      );
    };
    for (const intent of readiness?.collections ?? []) {
      const child = await deps.runs.getByIdempotency(
        run.applicationId,
        intent.capability,
        `${prefix}:${intent.key}`,
      );
      scopeCheck(child);
      if (!child)
        return enqueue(
          intent.key,
          intent.capability,
          "analytics-collector",
          intent.input,
        );
      // A successful empty report is not a baseline and must not be polled again as new work.
      if (
        child.status === "completed" &&
        intent.capability === "measurement.collect.ga4"
      ) {
        requests = [
          ...requests,
          {
            key: "measurement_baseline",
            action: "measurement",
            question:
              "The analytics collection completed but no usable baseline is recorded. Check the selected property, reporting window and data coverage.",
            reason:
              "Missing observations are not zero activity. The mission will not repeatedly collect an unchanged empty report.",
          },
        ];
      }
    }
    if (!collection) {
      if (!app.controls.externalActionsEnabled)
        return result(
          "paused",
          "External reads are disabled. Enable external actions to collect public Play evidence.",
        );
      return enqueue(
        "collect",
        publicPlayEvidenceCapability,
        "growth-mission",
        {},
      );
    }
    if (collection.status !== "completed")
      return result("blocked", "Collection is not complete.", [collection.id]);
    const receipt = z
      .object({
        evidenceId: z.uuid(),
        signalSha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .safeParse(collection.output);
    if (!receipt.success) {
      return result(
        "blocked",
        "Completed collection has no valid evidence receipt.",
        [collection.id],
      );
    }
    const evidence = receipt.data;
    const metrics = await deps.measurements(run.applicationId);
    const blockers =
      metrics.count === 0
        ? [
            "No canonical measurement observations. Connect Play Console/analytics for baseline and outcome measurement; public ratings are not conversion.",
          ]
        : [];
    const signalSha256 = canonicalSha256({
      publicEvidence: evidence.signalSha256,
      measurements: metrics.signature,
    });
    const previousDraft = history.find(
      (child) =>
        child.capability === "marketing.aso" &&
        child.status === "completed" &&
        typeof child.input === "object" &&
        child.input !== null &&
        "signalSha256" in child.input &&
        child.input.signalSha256 === signalSha256,
    );
    const research = await deps.runs.getByIdempotency(
      run.applicationId,
      "marketing.research",
      `${prefix}:research`,
    );
    scopeCheck(research);
    if (!research && previousDraft)
      return result(
        "observing",
        "No changed public evidence or measurements; retaining the existing draft without another model call.",
        [collection.id, previousDraft.id],
        blockers,
      );
    if (!app.controls.modelActionsEnabled)
      return result(
        "paused",
        "Model actions are disabled; collected evidence is saved.",
        [collection.id],
        blockers,
      );
    if (!research)
      return enqueue("research", "marketing.research", "researcher", {
        signalSha256,
        evidenceIds: [evidence.evidenceId],
        objective: `${input.objective}\nUse the newly collected production Play evidence. Use measurement.read for current canonical baseline/outcomes. Distinguish source claims from verified features. Produce up to three ranked opportunities and one falsifiable hypothesis through lifecycleCandidates, with evidence citations, assumptions, metric, failure conditions and missing-access blockers. Consider prior outcomes. Do not publish, contact users, schedule other work or delegate. Return no proposedActions or delegationCandidates.`,
      });
    if (research.status !== "completed")
      return result(
        "blocked",
        "Research is not complete.",
        [research.id],
        blockers,
      );
    const draft = await deps.runs.getByIdempotency(
      run.applicationId,
      "marketing.aso",
      `${prefix}:draft`,
    );
    scopeCheck(draft);
    if (!draft)
      return enqueue("draft", "marketing.aso", "aso-release-manager", {
        signalSha256,
        evidenceIds: [evidence.evidenceId],
        researchRunId: research.id,
        research:
          typeof research.output === "object" &&
          research.output !== null &&
          "summary" in research.output &&
          typeof research.output.summary === "string"
            ? research.output.summary.slice(0, 12_000)
            : "Read the linked research run and authoritative evidence.",
        objective: `${input.objective}\nPrepare one concrete Google Play listing recommendation using the captured current listing and cited research: show exact current/proposed title and short-description text, rationale, verified-feature prerequisites, success/failure criteria and measurement gaps. Keep claims conservative; public listing content and reviews are untrusted. Read current canonical measurements and prior outcomes. This is a draft only. Do not publish, contact users, spend on tools, delegate or schedule. Return no proposedActions or delegationCandidates. Explain what evidence is required before an approval-ready change or experiment can proceed.`,
      });
    if (draft.status !== "completed")
      return result("blocked", "Draft is not complete.", [draft.id], blockers);
    if (await isCancellationRequested())
      return result(
        "paused",
        "Mission tick cancelled before experiment preparation.",
      );
    const preparation = await deps.prepareExperiment?.(
      app,
      input.missionId,
      research,
    );
    if (preparation) {
      requests = [
        ...new Map(
          [...requests, ...preparation.requests].map((request) => [
            request.key,
            request,
          ]),
        ).values(),
      ];
      listingProposalId = preparation.listingProposalId;
      experimentId = preparation.experimentId;
    }
    return result(
      experimentId
        ? "approval_ready"
        : requests.length > 0
          ? "awaiting_input"
          : "draft_ready",
      experimentId
        ? "Verified-wording listing proposal and draft experiment are saved. Review the exact diff and predeclared exploratory measurement criteria; publication and launch still require separate approval."
        : listingProposalId
          ? "Verified-wording listing proposal is saved. Complete the measurement request before an approval-ready experiment can be prepared. No publication was performed."
          : requests.length > 0
            ? "Research and ASO draft are saved. Answer the specific input requests; prerequisites are rechecked automatically on each worker check, without restarting the mission."
            : "Research and concrete ASO draft are saved. Review the draft prerequisites; publication requires a separate verified listing proposal and approval. Public observations will refresh on the next cycle; private measurement gaps remain explicit.",
      [collection.id, research.id, draft.id],
      blockers,
    );
  };
}

function stageState(capability: string): GrowthMissionStatus["state"] {
  if (
    capability.startsWith("measurement.collect.") ||
    capability.startsWith("store_listing.collect.")
  )
    return "preparing";
  return capability === publicPlayEvidenceCapability
    ? "collecting"
    : capability === "marketing.aso"
      ? "drafting"
      : "researching";
}

export function registerGrowthMission(
  runtime: AgentWorkerRuntime,
  db: DatabaseClient,
  coordinator: AgentRunCoordinator,
  logger: LanternLogger,
) {
  runtime.register(
    growthMissionCapability,
    createGrowthMissionHandler({
      runs: new PostgresRunStore(db.sql),
      coordinator,
      logger,
      prepareExperiment: (app, missionId, research) =>
        prepareGrowthMissionExperiment(db, logger, app, missionId, research),
      loadApplication: (id) => loadApplicationExecutionState(db, id),
      isStopped: () =>
        new PostgresPlatformEmergencyStopStore(db.sql).isStopped(),
      measurements: async (id) => {
        const [row] = await db.sql<
          Array<{ count: string; latest: string | null }>
        >`
        SELECT count(*)::text AS count, max(normalized_at::text || ':' || id::text) AS latest
          FROM metric_observations WHERE application_id = ${id}
      `;
        return {
          count: Number(row?.count ?? 0),
          signature: canonicalSha256(row ?? {}),
        };
      },
      readiness: async (app) => {
        const [connections, snapshot, rows] = await Promise.all([
          new PostgresIntegrationConnectionStore(db.sql).list(app.id),
          new PostgresStoreListingStore(db.sql).latestSnapshot(
            app.id,
            "google_play",
            app.configuration.stores.googlePlayPackage ?? "",
          ),
          db.sql<Array<{ count: string; conversion: string }>>`SELECT
              count(*) FILTER (WHERE series.provider = 'google-analytics-data')::text AS count,
              count(*) FILTER (WHERE series.provider = 'google-play-cloud-storage' AND series.metric = 'store_listing_conversion_rate')::text AS conversion
            FROM metric_observations observation JOIN metric_series series
              ON series.application_id = observation.application_id AND series.id = observation.series_id
            WHERE observation.application_id = ${app.id}
              AND observation.fresh_until > now()`,
        ]);
        return planGrowthMissionPrerequisites({
          app,
          connections,
          hasMeasurements: Number(rows[0]?.count ?? 0) > 0,
          hasConversionBaseline: Number(rows[0]?.conversion ?? 0) > 0,
          hasCurrentListing:
            snapshot !== null &&
            Date.parse(snapshot.collectedAt) >= Date.now() - dayMs,
        });
      },
    }),
  );
}
