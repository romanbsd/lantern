import type { AgentExecutionContext } from "./worker-runtime.js";
import {
  CompanySchemaId,
  companySchemaDocument,
  type Run,
} from "@lantern/company-model";
import {
  GrowthMissionInputSchema,
  GrowthMissionRequestSchema,
  growthMissionCapability,
  publicPlayEvidenceCapability,
  type GrowthMissionStatus,
  type GrowthMissionRequest,
  type GrowthMissionAdvisory,
  type StoreConversionReportingCoverage,
  type PlayListingObservationPlanRead,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresPlatformEmergencyStopStore,
  PostgresPlayListingObservationPlanStore,
  PostgresRunStore,
  PostgresIntegrationConnectionStore,
  PostgresStoreListingStore,
  PostgresStoreConversionReadoutStore,
  PostgresListingIntentStore,
  type DatabaseClient,
} from "@lantern/db";
import type { AuditRecorder, LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { GrowthStageService } from "./growth-stage.js";
import { z } from "zod";
import {
  loadApplicationExecutionState,
  type ApplicationExecutionState,
} from "./application-execution-state.js";
import { schemaHash, type AgentRunCoordinator } from "./coordinator.js";
import { NonRetryableAgentError } from "./execution-error.js";
import { deterministicUuid } from "./deterministic-id.js";
import { planGrowthMissionPrerequisites } from "./growth-mission-readiness.js";
import {
  prepareGrowthMissionExperiment,
  loadGrowthMissionConversionBaseline,
  type MissionPreparation,
} from "./growth-mission-experiment.js";
import type { AgentWorkerRuntime } from "./worker-runtime.js";

type MissionRuns = Pick<
  PostgresRunStore,
  "listMissionRuns" | "getByIdempotency"
>;
type Measurements = { count: number; signature: string };
type GrowthMissionTrackedExperiment = {
  id: string;
  storeConversionPlan?:
    | {
        durationDays: number;
        binding: {
          publicationTarget?: { proposalId?: string | null } | null | undefined;
        } | null;
      }
    | null
    | undefined;
  storeConversionReadout?:
    | {
        status: "waiting_publication" | "collecting" | "blocked" | "completed";
        outcome: "target_met" | "target_not_met" | "inconclusive" | null;
        coveredDays: number;
        window: { durationDays: number } | null;
        blocker: string | null;
        reportingCoverage?: StoreConversionReportingCoverage | undefined;
      }
    | null
    | undefined;
};
export function mapGrowthMissionTracking(
  experiment: GrowthMissionTrackedExperiment,
) {
  const plan = experiment.storeConversionPlan;
  const readout = experiment.storeConversionReadout;
  if (!plan?.binding || !readout) return null;
  return {
    experimentId: experiment.id,
    proposalId: plan.binding.publicationTarget?.proposalId ?? null,
    status: readout.status,
    outcome: readout.outcome,
    coveredDays: readout.coveredDays,
    requiredDays: readout.window?.durationDays ?? plan.durationDays,
    blocker: readout.blocker,
    ...(readout.reportingCoverage
      ? { reportingCoverage: readout.reportingCoverage }
      : {}),
  };
}
const active = new Set<Run["status"]>(["queued", "running", "waiting"]);
const dayMs = 86_400_000;

export function createGrowthMissionHandler(deps: {
  runs: MissionRuns;
  coordinator: Pick<AgentRunCoordinator, "create">;
  loadApplication: (id: string) => Promise<ApplicationExecutionState | null>;
  measurements: (id: string) => Promise<Measurements>;
  prepareListingObservationPlan?: (applicationId: string) => Promise<{
    plan: unknown;
    evidenceId: string | null;
    notReadyReasons: string[];
    prospective?:
      | {
          decision: Pick<
            NonNullable<
              PlayListingObservationPlanRead["prospective"]
            >["decision"],
            "status" | "nextStep" | "rationale"
          >;
        }
      | undefined;
    activeIntentExperimentId?: string | undefined;
  }>;
  readiness?: (
    app: ApplicationExecutionState,
    options?: { refreshConversionExports: boolean },
  ) => Promise<ReturnType<typeof planGrowthMissionPrerequisites>>;
  hasActiveStoreConversionPlans?: (applicationId: string) => Promise<boolean>;
  prepareExperiment?: (
    app: ApplicationExecutionState,
    missionId: string,
    research: Run,
  ) => Promise<MissionPreparation>;
  approveStage?: (
    applicationId: string,
    stage: { listingProposalId: string; experimentId: string },
  ) => Promise<unknown>;
  trackListingIntents?: (
    applicationId: string,
    actor: { type: "system"; id: string; requestId: string },
  ) => Promise<number>;
  trackStoreConversions?: (
    applicationId: string,
    actor: {
      type: "system";
      id: string;
      requestId: string;
    },
  ) => Promise<
    Array<{
      experimentId: string;
      proposalId: string | null;
      status: "waiting_publication" | "collecting" | "blocked" | "completed";
      outcome: "target_met" | "target_not_met" | "inconclusive" | null;
      coveredDays: number;
      requiredDays: number;
      blocker: string | null;
      reportingCoverage?: StoreConversionReportingCoverage;
    }>
  >;
  isStopped: () => Promise<boolean>;
  logger: LanternLogger;
  now?: () => Date;
}) {
  return async ({ run, isCancellationRequested }: AgentExecutionContext) => {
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
    let futureMeasurementAdvisories: GrowthMissionAdvisory[] = [];
    let listingProposalId: string | null = null;
    let experimentId: string | null = null;
    const result = (
      state: GrowthMissionStatus["state"],
      summary: string,
      runIds: string[] = [],
      blockers: string[] = [],
    ): GrowthMissionStatus => {
      const resolved = requests.map((request) =>
        GrowthMissionRequestSchema.parse(request),
      );
      if (
        state === "blocked" &&
        !resolved.some((request) => request.kind === "system_failure")
      )
        resolved.unshift(
          GrowthMissionRequestSchema.parse({
            key: "stage_failure",
            action: "run",
            kind: "system_failure",
            runId: runIds[0] ?? run.id,
            question: "Lantern stopped at a system check.",
            reason:
              "Inspect the saved work before any retry. No setup answer is requested.",
          }),
        );
      if (
        state === "paused" &&
        !resolved.some((request) => request.kind === "safety_pause")
      )
        resolved.unshift(
          GrowthMissionRequestSchema.parse({
            key: "external_reads",
            action: "setup",
            kind: "safety_pause",
            question: "A safety control is pausing this mission.",
            reason:
              "Review the application and platform controls. Lantern will not change them automatically.",
          }),
        );
      return {
        missionId: input.missionId,
        cycle,
        state:
          state === "awaiting_input" &&
          resolved.some((request) => request.kind === "system_failure")
            ? "blocked"
            : state,
        summary,
        runIds,
        blockers,
        nextObservationAt,
        requests: resolved,
        listingProposalId,
        experimentId,
        ...(futureMeasurementAdvisories.length > 0
          ? { futureMeasurementAdvisories }
          : {}),
      };
    };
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
    if (!app.configuration.stores.googlePlayPackage) {
      requests = [
        {
          key: "listing_access",
          action: "setup",
          kind: "user_input",
          question:
            "Set this application's production Google Play package in Setup.",
          reason:
            "The mission needs the exact application identity before collecting evidence.",
        },
      ];
      return result(
        "awaiting_input",
        "Configure the production Google Play package.",
      );
    }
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
    const trackingActive =
      (await deps.hasActiveStoreConversionPlans?.(app.id)) ?? false;
    const readiness = await deps.readiness?.(app, {
      refreshConversionExports: trackingActive,
    });
    requests = readiness?.requests ?? [];
    if (deps.prepareListingObservationPlan) {
      try {
        const observation = await deps.prepareListingObservationPlan(app.id);
        if (
          observation.prospective &&
          observation.prospective.decision.status !== "draft_prepared"
        ) {
          futureMeasurementAdvisories = [
            {
              key: "future_intent_observation",
              kind: "user_input",
              question: observation.prospective.decision.nextStep,
              reason: observation.prospective.decision.rationale,
            },
          ];
        }
        if (observation.plan && observation.evidenceId) {
          deps.logger.info(
            {
              eventType:
                "growth_mission.play_listing_observation_plan_prepared",
              applicationId: app.id,
              companyId: app.companyId,
              runId: run.id,
              missionId: input.missionId,
              evidenceId: observation.evidenceId,
              actor: { kind: "service", id: "growth-mission" },
              outcome: "draft_prepared",
            },
            "Prepared the separate draft intent observation protocol",
          );
        } else if (
          observation.notReadyReasons.some(
            (reason) =>
              reason !== "no_csv_observations" &&
              reason !== "package_not_configured",
          )
        ) {
          deps.logger.warn(
            {
              eventType:
                "growth_mission.play_listing_observation_plan_not_ready",
              applicationId: app.id,
              companyId: app.companyId,
              runId: run.id,
              missionId: input.missionId,
              reasons: observation.notReadyReasons,
              actor: { kind: "service", id: "growth-mission" },
              outcome: "no_plan_written",
            },
            "Intent observation plan needs a refreshed or complete CSV baseline",
          );
          const clarification = ` Separate future draft intent observation readiness needs all three intent metrics for one closed Pacific reporting day; it does not satisfy the existing acquisition experiment baseline. Reasons: ${observation.notReadyReasons.join(", ")}.`;
          futureMeasurementAdvisories = [
            {
              key: "future_intent_observation",
              kind: "user_input",
              question:
                "Refresh the Google Play intent CSV for future draft measurement preparation.",
              reason: clarification.trim(),
            },
          ];
        }
      } catch (error) {
        deps.logger.error(
          {
            eventType: "growth_mission.play_listing_observation_plan_failed",
            applicationId: app.id,
            companyId: app.companyId,
            runId: run.id,
            missionId: input.missionId,
            actor: { kind: "service", id: "growth-mission" },
            outcome: "existing_mission_continues",
            err: normalizeError(error),
          },
          "Intent observation plan preparation failed; existing mission continues",
        );
        futureMeasurementAdvisories = [
          {
            key: "future_intent_observation",
            kind: "system_failure",
            question:
              "Future intent observation preparation needs system attention.",
            reason:
              "The existing acquisition mission continues. Inspect the logged preparation failure before retrying.",
          },
        ];
      }
    }
    const failed = history.find(
      (child) => !active.has(child.status) && child.status !== "completed",
    );
    if (failed) {
      requests = [
        ...requests,
        {
          key: "stage_failure",
          action: "run",
          kind: "system_failure",
          runId: failed.id,
          question:
            "A mission stage failed or was cancelled; Lantern needs system attention.",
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
          ? "A mission stage is waiting without an actionable input receipt; Lantern needs system attention."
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
      idempotencyKey = `${prefix}:${stage}`,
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
        idempotencyKey,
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
      const dailyConversionKey =
        trackingActive && intent.key.startsWith("conversion:")
          ? `mission:${input.missionId}:store-conversion:${intent.key.slice("conversion:".length)}:${now.toISOString().slice(0, 10)}`
          : `${prefix}:${intent.key}`;
      const child = await deps.runs.getByIdempotency(
        run.applicationId,
        intent.capability,
        dailyConversionKey,
      );
      scopeCheck(child);
      if (!child)
        return enqueue(
          intent.key,
          intent.capability,
          "analytics-collector",
          intent.input,
          dailyConversionKey,
        );
      // A successful empty report is not a baseline and must not be polled again as new work.
      if (
        child.status === "completed" &&
        [
          "measurement.collect.ga4",
          "measurement.collect.store_reports",
        ].includes(intent.capability)
      ) {
        const report = z
          .object({ observationCount: z.number().int().nonnegative() })
          .safeParse(child.output);
        const empty = report.success && report.data.observationCount === 0;
        requests = [
          ...requests,
          {
            key: "measurement_baseline",
            action: "measurement",
            kind: empty ? "awaiting_data" : "system_failure",
            runId: child.id,
            question: empty
              ? "The reporting collection completed without observations for this window."
              : "The completed reporting collection has no usable canonical baseline.",
            reason: empty
              ? "Missing observations are not zero activity. Lantern rechecks available data without repeatedly collecting the same empty report."
              : "System maintenance must inspect the saved receipt and measurement population. No new credential or setup answer is requested.",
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
    if (deps.trackListingIntents) {
      try {
        const count = await deps.trackListingIntents(run.applicationId, {
          type: "system",
          id: "growth-mission",
          requestId: deterministicUuid(
            `growth-mission:${run.id}:listing-intent-readout`,
          ),
        });
        if (count > 0)
          deps.logger.info(
            {
              eventType: "growth_mission.intent_readouts_refreshed",
              applicationId: run.applicationId,
              companyId: run.companyId,
              runId: run.id,
              actor: { kind: "service", id: "growth-mission" },
              count,
            },
            "Prospective intent readouts refreshed",
          );
      } catch (error) {
        deps.logger.warn(
          {
            eventType: "growth_mission.intent_readout_failed",
            applicationId: run.applicationId,
            companyId: run.companyId,
            runId: run.id,
            actor: { kind: "service", id: "growth-mission" },
            err: normalizeError(error),
          },
          "Prospective intent readout failed; continuing original acquisition tracking",
        );
      }
    }
    const tracked = await deps.trackStoreConversions?.(run.applicationId, {
      type: "system",
      id: "growth-mission",
      requestId: deterministicUuid(
        `growth-mission:${run.id}:store-conversion-readout`,
      ),
    });
    if (tracked && tracked.length > 0) {
      const selected = tracked.at(0);
      if (!selected) {
        deps.logger.warn({
          eventType: "growth_mission.store_conversion_tracking_empty",
          applicationId: run.applicationId,
          companyId: run.companyId,
          runId: run.id,
          missionId: input.missionId,
        });
        return result("blocked", "Tracking returned no experiment receipt.");
      }
      const blockers = [
        ...new Set(
          tracked.flatMap((item) => (item.blocker ? [item.blocker] : [])),
        ),
      ];
      const hasCurrentReportingGap = (item: (typeof tracked)[number]) =>
        item.coveredDays < item.requiredDays &&
        (item.reportingCoverage == null ||
          item.reportingCoverage.nextNeededClosedDay != null);
      const reportingGap =
        tracked.find(
          (item) =>
            hasCurrentReportingGap(item) &&
            item.reportingCoverage?.sourceState === "processing_mismatch",
        ) ?? tracked.find(hasCurrentReportingGap);
      if (reportingGap) {
        const coverage = reportingGap.reportingCoverage;
        const kind =
          coverage?.sourceState === "processing_mismatch"
            ? "system_failure"
            : "awaiting_data";
        const day = coverage?.nextNeededClosedDay;
        const latest = coverage?.latestReportingDay;
        const lastAttempt = coverage?.lastAttemptAt;
        const details = [
          day ? `Next needed reporting day: ${day}.` : null,
          latest ? `Latest provider reporting day: ${latest}.` : null,
          lastAttempt ? `Last reporting check: ${lastAttempt}.` : null,
          !coverage || coverage.sourceState === "unknown"
            ? "Provider reporting availability is unverified."
            : coverage.sourceState === "source_unavailable"
              ? "Reporting data is not currently available from the provider."
              : coverage.sourceState === "processing_mismatch"
                ? "Raw reporting data is present, but canonical observations do not match it."
                : null,
        ].filter((value): value is string => value !== null);
        const reportingRequest: GrowthMissionRequest = {
          key: "measurement_reporting",
          action: "measurement",
          kind,
          question:
            kind === "awaiting_data"
              ? "Wait for store conversion reporting data."
              : "Inspect store conversion reporting coverage.",
          reason: (
            details.join(" ") || "Reporting coverage remains incomplete."
          ).slice(0, 1_000),
          runId: run.id,
        };
        requests = [
          ...new Map(
            [...requests, reportingRequest].map((request) => [
              request.key,
              request,
            ]),
          ).values(),
        ];
      }
      const state = tracked.some((item) => item.status === "blocked")
        ? "blocked"
        : "observing";
      const summary = tracked
        .map((item) => {
          const proposal = item.proposalId
            ? ` proposal ${item.proposalId}`
            : " legacy untracked binding";
          const outcome = item.outcome ? ` outcome ${item.outcome}` : "";
          return `experiment ${item.experimentId}${proposal}: ${String(item.coveredDays)}/${String(item.requiredDays)} closed UTC days${outcome}`;
        })
        .join("; ")
        .slice(0, 1_900);
      const currentReportingRequest = requests.find(
        (request) => request.key === "measurement_reporting",
      );
      deps.logger.info(
        {
          eventType: "growth_mission.store_conversion_tracking_advanced",
          applicationId: run.applicationId,
          companyId: run.companyId,
          runId: run.id,
          missionId: input.missionId,
          experimentIds: tracked.map((item) => item.experimentId),
          proposalIds: tracked.flatMap((item) =>
            item.proposalId ? [item.proposalId] : [],
          ),
          status: state,
          coveredDays: tracked.reduce((sum, item) => sum + item.coveredDays, 0),
        },
        "Observed conversion readout tracking advanced",
      );
      const trackingResult = result(
        state,
        state === "blocked" ||
          currentReportingRequest?.kind === "system_failure"
          ? `Tracking bound observed plans; reporting needs system attention. No additional paid researcher or ASO loop started. ${summary}`
          : currentReportingRequest
            ? `Tracking bound observed plans; waiting for current reporting coverage. No additional paid researcher or ASO loop started. ${summary}`
            : `Tracking bound observed plans; no additional paid researcher or ASO loop started. ${summary}`,
        [collection.id],
        blockers,
      );
      return {
        ...trackingResult,
        listingProposalId: selected.proposalId,
        experimentId: selected.experimentId,
      };
    }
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
          [
            ...requests,
            ...preparation.requests.map((request) => {
              const reporting = requests.find(
                (existing) =>
                  existing.key === "measurement_baseline" &&
                  (existing.kind === "awaiting_data" ||
                    existing.kind === "system_failure"),
              );
              return request.key === "measurement_baseline" &&
                reporting &&
                request.kind !== "system_failure"
                ? reporting
                : request;
            }),
          ].map((request) => [request.key, request]),
        ).values(),
      ];
      listingProposalId = preparation.listingProposalId;
      experimentId = preparation.experimentId;
    }
    const preparationFailed = requests.some(
      (request) =>
        GrowthMissionRequestSchema.parse(request).kind === "system_failure",
    );
    const hasIndependentRequests = requests.length > 0;
    if (
      app.configuration.growthMission?.requireStageApproval === false &&
      !preparationFailed &&
      listingProposalId &&
      experimentId
    ) {
      if (await isCancellationRequested())
        return result(
          "paused",
          "Mission cancelled before automatic stage approval.",
        );
      const advanced = await deps.approveStage?.(app.id, {
        listingProposalId,
        experimentId,
      });
      if (advanced)
        return result(
          "observing",
          "The configured automatic stage policy approved the exact listing change and measurement plan. The publication worker and observation loop continue under independent controls.",
          [collection.id, research.id, draft.id],
          blockers,
        );
    }
    return result(
      preparationFailed
        ? "blocked"
        : experimentId
          ? "approval_ready"
          : hasIndependentRequests
            ? "awaiting_input"
            : "draft_ready",
      preparationFailed
        ? "Saved work needs system attention before this stage can become approval-ready. No setup answer is requested."
        : experimentId
          ? "Verified-wording listing proposal and draft experiment are saved. Review the exact diff and predeclared exploratory measurement criteria; publication and launch still require separate approval."
          : listingProposalId
            ? "Verified-wording listing proposal is saved. Complete the measurement request before an approval-ready experiment can be prepared. No publication was performed."
            : hasIndependentRequests
              ? "Research and ASO draft are saved. Follow the classified next steps below; prerequisites are rechecked automatically without restarting the mission."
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
  audit: AuditRecorder,
) {
  const stages = new GrowthStageService(db, audit);
  runtime.register(
    growthMissionCapability,
    createGrowthMissionHandler({
      runs: new PostgresRunStore(db.sql),
      coordinator,
      logger,
      prepareExperiment: (app, missionId, research) =>
        prepareGrowthMissionExperiment(db, logger, app, missionId, research),
      approveStage: (applicationId, prepared) =>
        stages.advanceAutomatic(applicationId, prepared),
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
      hasActiveStoreConversionPlans: async (applicationId) => {
        const rows = await db.sql<Array<{ active: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM experiments
             WHERE application_id = ${applicationId}
               AND specification #>> '{storeConversionPlan,method}' = 'observed_store_conversion_pre_post'
               AND specification #>> '{storeConversionPlan,binding}' IS NOT NULL
               AND specification #>> '{storeConversionPlan,binding,publicationTarget}' IS NOT NULL
               AND specification #> '{storeConversionReadout,status}' IS DISTINCT FROM '"completed"'::jsonb
               AND status NOT IN ('retired', 'won', 'lost', 'scaled')
          ) AS active
        `;
        return rows[0]?.active ?? false;
      },
      readiness: async (app, options) => {
        const [connections, snapshot, rows, baseline] = await Promise.all([
          new PostgresIntegrationConnectionStore(db.sql).list(app.id),
          new PostgresStoreListingStore(db.sql).latestSnapshot(
            app.id,
            "google_play",
            app.configuration.stores.googlePlayPackage ?? "",
          ),
          db.sql<Array<{ count: string }>>`SELECT
              count(*) FILTER (WHERE series.provider = 'google-analytics-data')::text AS count
            FROM metric_observations observation JOIN metric_series series
              ON series.application_id = observation.application_id AND series.id = observation.series_id
            WHERE observation.application_id = ${app.id}
              AND observation.fresh_until > now()`,
          loadGrowthMissionConversionBaseline(db, app.id),
        ]);
        return planGrowthMissionPrerequisites({
          app,
          connections,
          hasMeasurements: Number(rows[0]?.count ?? 0) > 0,
          hasConversionBaseline: options?.refreshConversionExports
            ? false
            : baseline !== null,
          hasCurrentListing:
            snapshot !== null &&
            Date.parse(snapshot.collectedAt) >= Date.now() - dayMs,
        });
      },
      prepareListingObservationPlan: async (applicationId) =>
        new PostgresPlayListingObservationPlanStore(db.sql).prepare(
          applicationId,
        ),
      trackListingIntents: async (applicationId, actor) =>
        (
          await new PostgresListingIntentStore(db.sql).advanceForApplication(
            applicationId,
            actor,
          )
        ).length,
      trackStoreConversions: async (applicationId, actor) => {
        const experiments = await new PostgresStoreConversionReadoutStore(
          db.sql,
        ).advanceForApplication(applicationId, actor);
        return experiments.flatMap((experiment) => {
          const mapped = mapGrowthMissionTracking(experiment);
          return mapped ? [mapped] : [];
        });
      },
    }),
  );
}
