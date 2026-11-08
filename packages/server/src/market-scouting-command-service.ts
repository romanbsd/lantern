import type { OperatorApplication } from "@lantern/contracts";
import {
  MarketScoutingDailySummarySchema,
  MarketScoutingActivationInputSchema,
  MarketScoutingPauseInputSchema,
  MarketScoutingPolicyConfigSchema,
  MarketScoutingPreviewInputSchema,
  MarketScoutingStatusSchema,
  publicForumProvider,
  publicForumReadScope,
  type MarketScoutingPolicyConfig,
} from "@lantern/contracts";
import type {
  ApplicationStore,
  IntegrationConnectionStore,
  MarketScoutingActivationIntent,
  PostgresMarketScoutingStore,
} from "@lantern/db";
import { canonicalSha256 } from "@lantern/db";
import type { AuditRecorder, LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import type { ScheduleCommandService } from "./schedule-command-service.js";

type MarketScoutingStore = Pick<
  PostgresMarketScoutingStore,
  | "getPolicy"
  | "getActivationRequest"
  | "getActivationIntent"
  | "listPendingActivationIntents"
  | "prepareActivationIntent"
  | "linkActivationIntentSchedule"
  | "completeActivationIntent"
  | "supersedeActivationIntent"
  | "activatePolicy"
  | "pausePolicy"
  | "listCycleReceipts"
  | "listPendingFindingsProjections"
  | "listCurrentFindings"
  | "countActiveCycles"
>;
type MarketScoutingSchedules = Pick<
  ScheduleCommandService,
  | "installMarketScoutingSchedule"
  | "setMarketScoutingScheduleEnabled"
  | "applicationCompanyId"
  | "getOwnedMarketScoutingSchedule"
  | "runScheduleNow"
>;

export type MarketScoutingSourceAuthorityResolver = {
  resolve(input: {
    applicationId: string;
    source: MarketScoutingPolicyConfig["sources"][number];
  }): Promise<{
    readiness: "ready" | "access_needed" | "unsupported";
    authorityRevision: string | null;
    reason: string | null;
  }>;
};

function validateDiscoveryUrls(config: MarketScoutingPolicyConfig): void {
  for (const source of config.sources) {
    const allowed = new Set(
      source.allowedHosts.map((host) => host.toLowerCase()),
    );
    for (const value of source.discoveryUrls) {
      const url = new URL(value);
      if (
        url.protocol !== "https:" ||
        (url.port !== "" && url.port !== "443") ||
        url.username !== "" ||
        url.password !== "" ||
        url.hash !== "" ||
        !allowed.has(url.hostname.toLowerCase())
      ) {
        throw new Error(
          `Discovery URL is outside the HTTPS host allowlist for ${source.sourceId}`,
        );
      }
    }
  }
}

export class MarketScoutingCommandService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly connections: IntegrationConnectionStore,
    private readonly store: MarketScoutingStore,
    private readonly schedules: MarketScoutingSchedules,
    private readonly audit: AuditRecorder,
    private readonly logger: LanternLogger,
    private readonly isStopped: () => Promise<boolean>,
    private readonly now: () => Date = () => new Date(),
    private readonly sourceAuthority?: MarketScoutingSourceAuthorityResolver,
  ) {}

  private async requireApplication(
    applicationId: string,
  ): Promise<OperatorApplication> {
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application)
      throw new Error("Market scouting application was not found");
    return application;
  }

  async preview(applicationId: string, rawInput: unknown) {
    const input = MarketScoutingPreviewInputSchema.parse(rawInput);
    const config = MarketScoutingPolicyConfigSchema.parse(input.config);
    validateDiscoveryUrls(config);
    const application = await this.requireApplication(applicationId);
    const companyId = await this.schedules.applicationCompanyId(applicationId);
    const currentPolicy = await this.store.getPolicy(applicationId);
    const stopped = await this.isStopped();
    const sources = await Promise.all(
      config.sources.map(async (source) => {
        const connection = await this.connections.get(
          applicationId,
          source.connectionId,
        );
        const supported = source.provider === publicForumProvider;
        const accountIdentity = connection?.accountIdentity;
        let boundOrigin: string | null = null;
        if (accountIdentity) {
          try {
            const origin = new URL(accountIdentity);
            if (
              origin.protocol === "https:" &&
              (origin.port === "" || origin.port === "443") &&
              origin.origin === accountIdentity &&
              origin.username === "" &&
              origin.password === ""
            )
              boundOrigin = origin.origin;
          } catch {
            boundOrigin = null;
          }
        }
        const boundHost = boundOrigin ? new URL(boundOrigin).hostname : null;
        const allowedHosts = new Set(
          source.allowedHosts.map((host) => host.toLowerCase()),
        );
        const discoveryWithinBinding =
          boundOrigin !== null &&
          boundHost !== null &&
          allowedHosts.has(boundHost) &&
          source.discoveryUrls.every((value) => {
            const url = new URL(value);
            return url.origin === boundOrigin && allowedHosts.has(url.hostname);
          });
        const authority = this.sourceAuthority
          ? await this.sourceAuthority.resolve({ applicationId, source })
          : {
              readiness: "access_needed" as const,
              authorityRevision: null,
              reason: "Source authority registry is unavailable",
            };
        const matches =
          supported &&
          connection !== null &&
          connection.applicationId === applicationId &&
          connection.companyId === companyId &&
          connection.scope === "application" &&
          connection.provider === source.provider &&
          connection.capabilities.includes("marketing.scout") &&
          connection.grantedScopes.includes(publicForumReadScope) &&
          discoveryWithinBinding &&
          connection.enabled &&
          authority.readiness === "ready" &&
          connection.health.status === "healthy";
        const reason = matches
          ? null
          : (authority.reason ??
            (authority.readiness === "unsupported" || !supported
              ? "No registered source authority supports this source"
              : "A matching enabled application-scoped connection and exact origin binding are required"));
        return {
          sourceId: source.sourceId,
          channel: source.channel,
          provider: source.provider,
          connectionId: source.connectionId,
          readiness: matches
            ? "configured"
            : authority.readiness === "unsupported" || !supported
              ? "unsupported"
              : "access_needed",
          authorityRevision: authority.authorityRevision,
          reason,
        } as const;
      }),
    );
    const policyDigest = canonicalSha256(config);
    const previewDigest = canonicalSha256({
      applicationId,
      companyId,
      policyDigest,
      expectedRevision: currentPolicy?.revision ?? null,
      expectedLifecycle: currentPolicy?.lifecycle ?? null,
      sources,
      active: application.status === "active",
      externalReadsEnabled: application.controls.externalActionsEnabled,
      platformStopped: stopped,
    });
    const blockers = [
      ...(application.status !== "active" ? ["application_not_active"] : []),
      ...(!application.controls.externalActionsEnabled
        ? ["application_external_reads_disabled"]
        : []),
      ...(stopped ? ["platform_stop_enabled"] : []),
      ...(config.sources.length === 0 ? ["no_sources_configured"] : []),
      ...sources
        .filter((source) => source.readiness !== "configured")
        .map((source) => `${source.sourceId}:access_needed`),
    ];
    return {
      applicationId,
      companyId,
      policyDigest,
      previewDigest,
      expectedRevision: currentPolicy?.revision ?? null,
      expectedLifecycle: currentPolicy?.lifecycle ?? null,
      config,
      sources,
      cadenceHours: config.cadenceHours,
      limits: config.limits,
      activatable: blockers.length === 0,
      blockers,
      createdAt: this.now().toISOString(),
    };
  }

  async activate(applicationId: string, rawInput: unknown, actorId: string) {
    const input = MarketScoutingActivationInputSchema.parse(rawInput);
    const existingIntent = await this.store.getActivationIntent(
      applicationId,
      input.requestId,
    );
    if (existingIntent) {
      if (existingIntent.previewDigest !== input.previewDigest)
        throw new Error(
          "Market scouting request id was reused with a different preview",
        );
      if (
        existingIntent.status === "completed" ||
        existingIntent.status === "superseded"
      ) {
        const receipt = await this.store.getActivationRequest(
          applicationId,
          input.requestId,
        );
        if (receipt) return receipt;
        throw new Error(
          "Market scouting activation intent has no settled receipt",
        );
      }
      await this.reconcileActivationIntent(existingIntent);
      const receipt = await this.store.getActivationRequest(
        applicationId,
        input.requestId,
      );
      if (!receipt)
        throw new Error(
          "Market scouting activation remains pending reconciliation",
        );
      return receipt;
    }
    const preview = await this.preview(applicationId, { config: input.config });
    if (preview.previewDigest !== input.previewDigest)
      throw new Error(
        "Market scouting preview changed; request a fresh preview",
      );
    if (!preview.activatable)
      throw new Error(
        `Market scouting cannot activate: ${preview.blockers.join(", ")}`,
      );
    const companyId = await this.schedules.applicationCompanyId(applicationId);
    const now = this.now();
    const intent = await this.store.prepareActivationIntent({
      applicationId,
      companyId,
      config: preview.config,
      policyDigest: preview.policyDigest,
      previewDigest: preview.previewDigest,
      requestId: input.requestId,
      actorId,
      now: now.toISOString(),
      expectedRevision: preview.expectedRevision,
      expectedLifecycle: preview.expectedLifecycle,
    });
    await this.reconcileActivationIntent(intent);
    const receipt = await this.store.getActivationRequest(
      applicationId,
      input.requestId,
    );
    if (!receipt)
      throw new Error(
        "Market scouting activation remains pending reconciliation",
      );
    return receipt;
  }

  async reconcilePendingActivationIntents(): Promise<void> {
    const pending = await this.store.listPendingActivationIntents(50);
    for (const intent of pending) {
      try {
        await this.reconcileActivationIntent(intent);
      } catch (error) {
        this.logger.error(
          {
            eventType: "market_scouting.activation_reconcile_failed",
            applicationId: intent.applicationId,
            requestId: intent.requestId,
            err: normalizeError(error),
          },
          "Market scouting activation reconciliation failed",
        );
      }
    }
  }

  private async reconcileActivationIntent(
    intent: MarketScoutingActivationIntent,
  ) {
    if (intent.status !== "pending") return;
    let currentIntent = intent;
    let scheduleId = intent.scheduleId;
    const sameHead = async () => {
      const head = await this.store.getPolicy(currentIntent.applicationId);
      if (currentIntent.policyRevision === null) {
        return (
          (head?.revision ?? null) === currentIntent.expectedRevision &&
          (head?.lifecycle ?? null) === currentIntent.expectedLifecycle
        );
      }
      return (
        head?.revision === currentIntent.policyRevision &&
        head.lifecycle === "active" &&
        head.activationRequestId === currentIntent.requestId
      );
    };
    const supersedeIfStale = async () => {
      if (await sameHead()) return false;
      await this.store.supersedeActivationIntent({
        applicationId: intent.applicationId,
        requestId: intent.requestId,
        now: this.now().toISOString(),
      });
      const head = await this.store.getPolicy(intent.applicationId);
      if (
        head?.lifecycle === "paused" &&
        scheduleId !== null &&
        head.scheduleId === scheduleId
      ) {
        await this.schedules.setMarketScoutingScheduleEnabled(
          intent.applicationId,
          scheduleId,
          false,
          intent.actorId,
        );
      }
      return true;
    };
    if (await supersedeIfStale()) return;
    const schedule = await this.schedules.installMarketScoutingSchedule(
      intent.applicationId,
      intent.actorId,
    );
    scheduleId = schedule.id;
    if (await supersedeIfStale()) return;
    const linked = await this.store.linkActivationIntentSchedule({
      applicationId: intent.applicationId,
      requestId: intent.requestId,
      scheduleId: schedule.id,
      now: this.now().toISOString(),
    });
    if (!linked) return;
    if (intent.policyRevision === null) {
      const now = this.now();
      await this.store.activatePolicy({
        applicationId: intent.applicationId,
        companyId: intent.companyId,
        config: intent.config,
        policyDigest: intent.policyDigest,
        previewDigest: intent.previewDigest,
        requestId: intent.requestId,
        scheduleId: schedule.id,
        nextDueAt: now.toISOString(),
        actorId: intent.actorId,
        now: now.toISOString(),
      });
      const persistedIntent = await this.store.getActivationIntent(
        currentIntent.applicationId,
        currentIntent.requestId,
      );
      if (!persistedIntent) {
        throw new Error(
          "Market scouting activation intent disappeared after policy commit",
        );
      }
      currentIntent = persistedIntent;
    }
    if (await supersedeIfStale()) return;
    const activeSchedule =
      await this.schedules.setMarketScoutingScheduleEnabled(
        intent.applicationId,
        schedule.id,
        true,
        intent.actorId,
      );
    if (await supersedeIfStale()) return;
    await this.audit({
      eventType: "market_scouting.activated",
      message: "Application market scouting was activated",
      companyId: intent.companyId,
      applicationId: intent.applicationId,
      actor: { kind: "human", id: intent.actorId },
      metadata: {
        policyRevision: currentIntent.policyRevision,
        policyDigest: intent.policyDigest,
        scheduleId: schedule.id,
      },
    });
    if (await supersedeIfStale()) return;
    await this.schedules.runScheduleNow(
      intent.applicationId,
      activeSchedule.id,
      { requestId: intent.requestId },
      intent.actorId,
    );
    const policyRevision = currentIntent.policyRevision;
    if (policyRevision === null) {
      throw new Error("Market scouting activation policy revision is missing");
    }
    const completed = await this.store.completeActivationIntent({
      applicationId: currentIntent.applicationId,
      requestId: currentIntent.requestId,
      policyRevision,
      now: this.now().toISOString(),
    });
    if (!completed) {
      await this.store.supersedeActivationIntent({
        applicationId: currentIntent.applicationId,
        requestId: currentIntent.requestId,
        now: this.now().toISOString(),
      });
    }
  }

  async pause(applicationId: string, rawInput: unknown, actorId: string) {
    const input = MarketScoutingPauseInputSchema.parse(rawInput);
    const policy = await this.store.getPolicy(applicationId);
    if (policy?.revision !== input.expectedRevision)
      throw new Error("Market scouting policy revision changed");
    if (policy.lifecycle === "paused") {
      if (policy.scheduleId)
        await this.schedules.setMarketScoutingScheduleEnabled(
          applicationId,
          policy.scheduleId,
          false,
          actorId,
        );
      return policy;
    }
    const now = this.now().toISOString();
    const paused = await this.store.pausePolicy({
      applicationId,
      expectedRevision: policy.revision,
      now,
    });
    if (!paused) throw new Error("Market scouting policy changed during pause");
    if (policy.scheduleId)
      await this.schedules.setMarketScoutingScheduleEnabled(
        applicationId,
        policy.scheduleId,
        false,
        actorId,
      );
    await this.audit({
      eventType: "market_scouting.paused",
      message: "Application market scouting was paused",
      companyId: policy.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        policyRevision: policy.revision,
        scheduleId: policy.scheduleId,
      },
    });
    return { ...policy, lifecycle: "paused" as const, updatedAt: now };
  }

  async current(applicationId: string) {
    try {
      return await this.store.getPolicy(applicationId);
    } catch (error) {
      this.logger.error(
        {
          eventType: "market_scouting.policy_read_failed",
          applicationId,
          err: normalizeError(error),
        },
        "Market scouting policy read failed",
      );
      throw error;
    }
  }

  async status(applicationId: string) {
    const application = await this.requireApplication(applicationId);
    const currentVerifiedClaims = [
      ...new Set(application.configuration.verifiedProductClaims ?? []),
    ]
      .map((claim) => claim.trim())
      .filter(Boolean)
      .sort();
    const companyId = await this.schedules.applicationCompanyId(applicationId);
    const utcDay = this.now().toISOString().slice(0, 10);
    const dayStart = `${utcDay}T00:00:00.000Z`;
    const dayEndDate = new Date(`${utcDay}T00:00:00.000Z`);
    dayEndDate.setUTCDate(dayEndDate.getUTCDate() + 1);
    const [
      policy,
      receipts,
      dayReceiptWindow,
      connections,
      dayCurrentFindings,
      dayPendingFindings,
      findings,
      activeCycleCount,
    ] = await Promise.all([
      this.store.getPolicy(applicationId),
      this.store.listCycleReceipts(applicationId, 20),
      this.store.listCycleReceipts(applicationId, 1001, {
        from: dayStart,
        before: dayEndDate.toISOString(),
      }),
      this.connections.list(applicationId),
      this.store.listCurrentFindings(applicationId, {
        limit: 1001,
        from: dayStart,
        before: dayEndDate.toISOString(),
        currentVerifiedClaims,
      }),
      this.store.listPendingFindingsProjections(applicationId, 1001, {
        from: dayStart,
        before: dayEndDate.toISOString(),
      }),
      this.store.listCurrentFindings(applicationId, {
        limit: 20,
        currentVerifiedClaims,
      }),
      this.store.countActiveCycles(applicationId),
    ]);
    const forumConnections = connections
      .filter(
        (connection) =>
          connection.applicationId === applicationId &&
          connection.companyId === companyId &&
          connection.scope === "application" &&
          connection.provider === publicForumProvider &&
          connection.capabilities.includes("marketing.scout") &&
          connection.grantedScopes.includes(publicForumReadScope),
      )
      .map((connection) => ({
        id: connection.id,
        displayName: connection.displayName,
        accountIdentity: connection.accountIdentity,
        enabled: connection.enabled,
        healthStatus: connection.health.status,
      }));
    const readiness = policy
      ? await this.preview(applicationId, { config: policy.config })
      : null;
    const schedule = policy?.scheduleId
      ? await this.schedules.getOwnedMarketScoutingSchedule(
          applicationId,
          policy.scheduleId,
        )
      : null;
    const latest = receipts[0] ?? null;
    const dailyHistoryTruncated = dayReceiptWindow.length > 1000;
    const currentClaimSet = new Set(currentVerifiedClaims);
    const visibleDayFindings = dayCurrentFindings.filter((finding) =>
      currentClaimSet.has(finding.claim),
    );
    const visibleFindings = findings.filter((finding) =>
      currentClaimSet.has(finding.claim),
    );
    const dailyProjectionPartial =
      dayPendingFindings.length > 0 || dayCurrentFindings.length > 1000;
    const uniqueDayFindingCount = new Set(
      visibleDayFindings.map((finding) => finding.opportunityId),
    ).size;
    const currentFindings = [
      ...new Map(
        visibleFindings.map((finding) => [finding.opportunityId, finding]),
      ).values(),
    ];
    const dayCycles = dayReceiptWindow.slice(0, 1000);
    const daySources = dayCycles.flatMap((receipt) => receipt.sources);
    const latestDayCycle = dayCycles[0] ?? null;
    const running = activeCycleCount > 0;
    const unknownExecution = dayCycles.some(
      (receipt) => receipt.status === "unknown",
    );
    const successfulSourceCount = daySources.filter((source) =>
      ["succeeded", "empty"].includes(source.outcome),
    ).length;
    const blockedSourceCount = daySources.filter(
      (source) => source.outcome === "blocked",
    ).length;
    const failedSourceCount = daySources.filter(
      (source) => source.outcome === "failed",
    ).length;
    const dailyCostUnknown =
      running ||
      unknownExecution ||
      dailyHistoryTruncated ||
      dailyProjectionPartial ||
      dayCycles.length === 0 ||
      dayCycles.some(
        (receipt) =>
          receipt.costStatus === "unknown" || receipt.costMicros === null,
      );
    const dailyCostEstimated = dayCycles.some(
      (receipt) => receipt.costStatus === "estimated",
    );
    const dailyCostMicros = dailyCostUnknown
      ? null
      : dayCycles
          .reduce(
            (total, receipt) => total + BigInt(receipt.costMicros ?? "0"),
            0n,
          )
          .toString();
    const sourceState = !policy
      ? "not_configured"
      : running
        ? "running"
        : policy.lifecycle === "paused"
          ? "paused"
          : unknownExecution
            ? "unknown"
            : dailyHistoryTruncated
              ? "partial"
              : dayCycles.length === 0
                ? "not_due"
                : failedSourceCount > 0 ||
                    blockedSourceCount > 0 ||
                    dayCycles.some((receipt) => receipt.status === "partial")
                  ? successfulSourceCount > 0
                    ? "partial"
                    : failedSourceCount > 0
                      ? "failed"
                      : "partial"
                  : daySources.length > 0 &&
                      daySources.every((source) => source.outcome === "empty")
                    ? "unchanged"
                    : "observed";
    const state =
      dailyProjectionPartial &&
      (sourceState === "observed" || sourceState === "unchanged")
        ? "partial"
        : sourceState;
    const dailyCoveragePartial =
      dailyHistoryTruncated || dailyProjectionPartial;
    const dailySummary = MarketScoutingDailySummarySchema.parse({
      day: utcDay,
      coverage: dailyCoveragePartial ? "partial" : "complete",
      state,
      activeCycleCount,
      cycleCount: dailyCoveragePartial ? null : dayCycles.length,
      successfulSourceCount: dailyCoveragePartial
        ? null
        : successfulSourceCount,
      blockedSourceCount: dailyCoveragePartial ? null : blockedSourceCount,
      failedSourceCount: dailyCoveragePartial ? null : failedSourceCount,
      newEvidenceCount: dailyCoveragePartial
        ? null
        : new Set(daySources.flatMap((source) => source.evidenceIds)).size,
      duplicateEvidenceCount: dailyCoveragePartial
        ? null
        : dayCycles.reduce(
            (total, receipt) => total + receipt.duplicateCount,
            0,
          ),
      findingCount: dailyCoveragePartial ? null : uniqueDayFindingCount,
      costStatus: dailyCostUnknown
        ? "unknown"
        : dailyCostEstimated
          ? "estimated"
          : "confirmed",
      costMicros: dailyCostMicros,
      latestAttemptAt: latestDayCycle?.startedAt ?? null,
      latestSuccessAt:
        daySources
          .map((source) => source.lastSuccessAt)
          .filter((value): value is string => value !== null)
          .sort()
          .at(-1) ?? null,
      latestSourceAt:
        daySources
          .map((source) => source.latestSourceAt)
          .filter((value): value is string => value !== null)
          .sort()
          .at(-1) ?? null,
      nextDueAt: policy?.nextDueAt ?? null,
      nextAction:
        state === "not_configured"
          ? "Configure the public forum sources available to this application."
          : state === "paused"
            ? "Scouting is paused. Review saved source policy before resuming."
            : state === "running"
              ? "Wait for the current source checks to finish."
              : state === "unknown"
                ? "A cycle outcome is ambiguous. Inspect its saved receipt before taking any retry action."
                : state === "partial" || state === "failed"
                  ? "Review source access and the latest cycle before the next scheduled check."
                  : state === "not_due"
                    ? "The next scheduled check has not run yet."
                    : state === "unchanged"
                      ? "No new source evidence was found in today's completed checks."
                      : "Review the new evidence and proposed opportunities below.",
    });
    return MarketScoutingStatusSchema.parse({
      applicationId,
      activeCycleCount,
      policy: policy
        ? {
            revision: policy.revision,
            digest: policy.policyDigest,
            lifecycle: policy.lifecycle,
            config: policy.config,
          }
        : null,
      schedule: schedule
        ? {
            id: schedule.id,
            enabled: schedule.enabled,
            cronExpression: schedule.cronExpression,
            timezone: schedule.timezone,
          }
        : null,
      nextDueAt: policy?.nextDueAt ?? null,
      readiness: readiness
        ? {
            activatable: readiness.activatable,
            blockers: readiness.blockers,
            sources: readiness.sources,
          }
        : {
            activatable: false,
            blockers: ["policy_not_configured"],
            sources: [],
          },
      forumConnections,
      latestAttemptAt: latest?.startedAt ?? null,
      latestSuccessAt:
        latest?.sources
          .map((source) => source.lastSuccessAt)
          .filter((value): value is string => value !== null)
          .sort()
          .at(-1) ?? null,
      latest,
      sources: latest?.sources ?? [],
      history: receipts,
      dailySummary,
      findings: currentFindings.slice(0, 20),
    });
  }
}
