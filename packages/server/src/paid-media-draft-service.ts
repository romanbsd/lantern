import { randomUUID } from "node:crypto";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  adportAdapterRevision,
  isPaidMediaConnectionEligible,
  ApplicationConfigurationSchema,
  PaidMediaDraftAppendRequestSchema,
  PaidMediaDraftCreateRequestSchema,
  PaidMediaDraftPreviewRequestSchema,
  PaidMediaDraftWithdrawRequestSchema,
  PAID_MEDIA_PROVIDER_PREVIEW_EVIDENCE_SOURCE,
  type PaidMediaDraftSpec,
} from "@lantern/contracts";
import type { AdportCampaignPreview } from "@lantern/adapters";
import {
  canonicalSha256,
  localDate,
  PAID_MEDIA_SPEND_SEMANTICS,
  assessPaidMediaProviderDraft,
  paidMediaBudgetAgentId,
  paidMediaBudgetToolId,
  simulatePaidMediaSpend,
  type PaidMediaDraftReasonCode,
  type PaidMediaReconciliationFacts,
  type PaidMediaSimulation,
  type PaidMediaProviderDraftReadiness,
} from "@lantern/core";
import {
  PaidMediaDraftConflictError,
  PaidMediaDraftNotFoundError,
  type BudgetQuote,
  type PaidMediaBinding,
  type PaidMediaDraftRevision,
  type PostgresBudgetStore,
  type PostgresPaidMediaDraftStore,
  type PostgresPaidMediaReconciliationStore,
  type IntegrationConnectionStore,
  type PostgresEvidenceStore,
} from "@lantern/db";
import type { AuditRecorder, LanternLogger } from "@lantern/observability";

/** Readiness or spend policy refused the draft; nothing was persisted. */
export class PaidMediaDraftRejectedError extends Error {
  override readonly name = "PaidMediaDraftRejectedError";
  constructor(readonly simulation: PaidMediaSimulation) {
    super(`Paid-media draft rejected: ${simulation.reasonCodes.join(", ")}`);
  }
}

export class PaidMediaProviderPreviewUnavailableError extends Error {
  override readonly name = "PaidMediaProviderPreviewUnavailableError";
  constructor(readonly reason: string) {
    super(`Paid-media provider preview unavailable: ${reason}`);
  }
}

export type PaidMediaDraftPolicy = {
  revision: string;
  reconciliationMaxAgeHours: number;
  allowPartialReconciliation: boolean;
  baselineMaxAgeHours: number;
  budgetQuoteTtlSeconds: number;
};

const defaultPaidMediaDraftPolicy: PaidMediaDraftPolicy = {
  revision: "paid-media-draft-policy@1",
  reconciliationMaxAgeHours: 36,
  allowPartialReconciliation: false,
  baselineMaxAgeHours: 72,
  budgetQuoteTtlSeconds: 900,
};

export type PaidMediaDraftDependencies = {
  drafts: Pick<
    PostgresPaidMediaDraftStore,
    | "hydrate"
    | "findRequest"
    | "create"
    | "append"
    | "withdraw"
    | "history"
    | "withdrawal"
    | "listSummaries"
  >;
  bindings: Pick<
    PostgresPaidMediaReconciliationStore,
    "getBinding" | "latestRevisions"
  >;
  budgets: Pick<PostgresBudgetStore, "quote">;
  audit: AuditRecorder;
  evidence: Pick<
    PostgresEvidenceStore,
    "record" | "listPaidMediaProviderPreviews"
  >;
  logger: LanternLogger;
  connections?: Pick<IntegrationConnectionStore, "get">;
  previewClientFor?: (
    connection: NonNullable<
      Awaited<ReturnType<IntegrationConnectionStore["get"]>>
    >,
    provider: PaidMediaBinding["upstreamProvider"],
  ) => {
    previewPausedCampaignShell(
      input: Record<string, unknown>,
    ): Promise<AdportCampaignPreview>;
  };
  policy?: Partial<PaidMediaDraftPolicy>;
  now?: () => Date;
};

type Evaluation = {
  spec: PaidMediaDraftSpec;
  companyId: string;
  binding: PaidMediaBinding;
  budgetQuote: BudgetQuote | null;
  simulation: PaidMediaSimulation;
  providerDraftReadiness: PaidMediaProviderDraftReadiness;
  evaluatedAt: string;
};

const TERMINAL_CAMPAIGN = new Set(["completed", "cancelled"]);
const APPROVED_ASSET = new Set(["approved", "published"]);
const DAY_MS = 86_400_000;

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * M12-S02a: Lantern-local paid-media drafts. Every authority (binding,
 * campaign, creatives, measurement, reconciliation, budget) is re-hydrated
 * on each evaluation; nothing here contacts a provider, reserves budget, or
 * creates an ExternalAction. Activation (M12-S03) must re-validate.
 */
export class PaidMediaDraftService {
  private readonly policy: PaidMediaDraftPolicy;
  private readonly now: () => Date;

  constructor(private readonly deps: PaidMediaDraftDependencies) {
    this.policy = { ...defaultPaidMediaDraftPolicy, ...deps.policy };
    this.now = deps.now ?? (() => new Date());
  }

  async list(applicationId: string, limit: number) {
    const rows = await this.deps.drafts.listSummaries(applicationId, limit + 1);
    return { drafts: rows.slice(0, limit), hasMore: rows.length > limit };
  }

  async providerPreviewHistory(applicationId: string, draftId: string) {
    const evidence = await this.deps.evidence.listPaidMediaProviderPreviews(
      applicationId,
      draftId,
    );
    const { revision, withdrawal } = await this.current(applicationId, draftId);
    if (!revision) throw new PaidMediaDraftNotFoundError();
    return {
      currentRevisionId: revision.revisionId,
      withdrawn: withdrawal !== null,
      evidence,
    };
  }

  /** Evaluates without persisting anything. */
  async preview(applicationId: string, raw: unknown) {
    const { spec } = PaidMediaDraftPreviewRequestSchema.parse(raw);
    const evaluation = await this.evaluate(applicationId, spec);
    const preview = {
      spec,
      authority: authority(evaluation.binding),
      budgetQuote: evaluation.budgetQuote,
      simulation: evaluation.simulation,
      providerDraftReadiness: evaluation.providerDraftReadiness,
      evaluatedAt: evaluation.evaluatedAt,
    };
    return { ...preview, previewSha256: canonicalSha256(preview) };
  }

  /** Preview the current saved revision only. This never returns adport's apply token. */
  async providerPreview(
    applicationId: string,
    draftId: string,
    expectedRevisionId: string,
    actorId: string,
  ) {
    const current = await this.current(applicationId, draftId);
    const revision = current.revision;
    if (
      !revision ||
      current.withdrawal ||
      revision.revisionId !== expectedRevisionId
    )
      throw new PaidMediaDraftConflictError(
        "Draft was withdrawn or revised; refresh before provider preview",
      );
    const evaluation = await this.evaluateEligible(
      applicationId,
      revision.spec,
      actorId,
    );
    const shell = evaluation.providerDraftReadiness.campaignShell;
    if (!shell)
      throw new PaidMediaProviderPreviewUnavailableError(
        "No safe paused campaign shell maps from this revision",
      );
    if (
      evaluation.binding.id !== revision.bindingId ||
      evaluation.binding.accountIdentity !== revision.accountIdentity ||
      evaluation.binding.upstreamProvider !== revision.upstreamProvider
    )
      throw new PaidMediaProviderPreviewUnavailableError(
        "Binding authority changed",
      );
    if (!this.deps.connections || !this.deps.previewClientFor)
      throw new PaidMediaProviderPreviewUnavailableError(
        "Provider preview is not configured",
      );
    const connection = await this.deps.connections.get(
      applicationId,
      evaluation.binding.connectionId,
    );
    if (
      !connection ||
      !isPaidMediaConnectionEligible(
        connection,
        applicationId,
        evaluation.binding.accountIdentity,
      ) ||
      !connection.secretRef ||
      connection.manifestRevision !== adportAdapterRevision
    )
      throw new PaidMediaProviderPreviewUnavailableError(
        "Bound adport connection is unavailable or under-scoped",
      );
    const providerPreview = await this.deps
      .previewClientFor(connection, evaluation.binding.upstreamProvider)
      .previewPausedCampaignShell(shell.input);
    const preview = {
      draftId,
      revisionId: revision.revisionId,
      localSimulationSha256: evaluation.simulation.digest,
      campaignShellSha256: shell.sha256,
      provider: evaluation.binding.upstreamProvider,
      providerPreview,
      completeDraftRepresentable: false as const,
      unmappedFields: evaluation.providerDraftReadiness.unmappedFields,
      applied: false as const,
      evaluatedAt: evaluation.evaluatedAt,
    };
    const previewSha256 = canonicalSha256(preview);
    const observedAt = this.now().toISOString();
    const content = { ...preview, previewSha256 };
    const contentSha256 = canonicalSha256(content);
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: randomUUID(),
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: evaluation.companyId,
      applicationId,
      createdAt: observedAt,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [
        {
          kind: "upstream",
          source: `integration:${connection.provider}:${connection.id}`,
          observedAt,
          contentSha256: canonicalSha256(providerPreview),
          revision: connection.manifestRevision,
        },
      ],
      source: PAID_MEDIA_PROVIDER_PREVIEW_EVIDENCE_SOURCE,
      observedAt,
      content,
      contentSha256,
      confidence: providerPreview.serverValidated ? 1 : 0.5,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
    const stored = await this.deps.evidence.record(evidence);
    await this.deps.audit({
      eventType: "paid_media.provider_shell_previewed",
      message:
        "Paused paid-media campaign shell previewed; no remote draft was created",
      applicationId,
      companyId: evaluation.companyId,
      actor: { kind: "human", id: actorId },
      metadata: {
        draftId,
        revisionId: revision.revisionId,
        previewSha256,
        evidenceId: stored.id,
        serverValidated: providerPreview.serverValidated,
      },
    });
    // The provider may have taken long enough for an operator to revise or
    // withdraw the draft. Keep the observation, but never present it as a
    // validation of the now-current revision.
    const latest = await this.current(applicationId, draftId);
    return {
      ...preview,
      previewSha256,
      evidenceId: stored.id,
      draftStateAtResponse: {
        currentRevisionId: latest.revision?.revisionId ?? null,
        withdrawn: latest.withdrawal !== null,
        revisionStillCurrent:
          latest.withdrawal === null &&
          latest.revision?.revisionId === revision.revisionId,
      },
    };
  }

  async create(applicationId: string, raw: unknown, actorId: string) {
    const request = PaidMediaDraftCreateRequestSchema.parse(raw);
    const requestSha256 = canonicalSha256({
      operation: "create",
      spec: request.spec,
    });
    const replay = await this.replay(
      applicationId,
      request.requestId,
      requestSha256,
    );
    if (replay) return { revision: replay, replayed: true };
    const evaluation = await this.evaluateEligible(
      applicationId,
      request.spec,
      actorId,
    );
    const result = await this.deps.drafts.create(
      this.revisionInput(
        applicationId,
        request.requestId,
        requestSha256,
        evaluation,
        actorId,
      ),
    );
    await this.recordRevision(
      "paid_media.draft_created",
      evaluation,
      result,
      actorId,
    );
    return result;
  }

  async append(
    applicationId: string,
    draftId: string,
    raw: unknown,
    actorId: string,
  ) {
    const request = PaidMediaDraftAppendRequestSchema.parse(raw);
    const requestSha256 = canonicalSha256({
      operation: "append",
      draftId,
      expectedCurrentRevision: request.expectedCurrentRevision,
      spec: request.spec,
    });
    const replay = await this.replay(
      applicationId,
      request.requestId,
      requestSha256,
    );
    if (replay) return { revision: replay, replayed: true };
    // Check the fixed binding/campaign before evaluating so a change is
    // always a 409, never a 422 against the other binding's authority.
    const [current] = (await this.requireDraft(applicationId, draftId)).slice(
      -1,
    );
    if (
      current?.spec.bindingId !== request.spec.bindingId ||
      current.spec.campaignId !== request.spec.campaignId
    )
      throw new PaidMediaDraftConflictError(
        "A draft's binding and campaign cannot change; create a new draft",
      );
    const evaluation = await this.evaluateEligible(
      applicationId,
      request.spec,
      actorId,
    );
    const result = await this.deps.drafts.append({
      ...this.revisionInput(
        applicationId,
        request.requestId,
        requestSha256,
        evaluation,
        actorId,
      ),
      draftId,
      expectedCurrentRevision: request.expectedCurrentRevision,
    });
    await this.recordRevision(
      "paid_media.draft_revised",
      evaluation,
      result,
      actorId,
    );
    return result;
  }

  async withdraw(
    applicationId: string,
    draftId: string,
    raw: unknown,
    actorId: string,
  ) {
    const request = PaidMediaDraftWithdrawRequestSchema.parse(raw);
    const [current] = (await this.requireDraft(applicationId, draftId)).slice(
      -1,
    );
    const result = await this.deps.drafts.withdraw({
      applicationId,
      draftId,
      requestId: request.requestId,
      requestSha256: canonicalSha256({
        operation: "withdraw",
        draftId,
        expectedCurrentRevision: request.expectedCurrentRevision,
        reason: request.reason,
      }),
      expectedCurrentRevision: request.expectedCurrentRevision,
      reason: request.reason,
      createdBy: actorId,
    });
    if (result.replayed) return result;
    await this.deps.audit({
      eventType: "paid_media.draft_withdrawn",
      message: "Paid-media draft withdrawn",
      applicationId,
      companyId: current?.companyId ?? null,
      actor: { kind: "human", id: actorId },
      metadata: {
        draftId,
        revisionId: result.withdrawal.revisionId,
        requestId: request.requestId,
      },
    });
    return result;
  }

  async current(applicationId: string, draftId: string) {
    const revisions = await this.requireDraft(applicationId, draftId);
    const withdrawal = await this.deps.drafts.withdrawal(
      applicationId,
      draftId,
    );
    const latest = revisions[revisions.length - 1];
    return { revision: latest, withdrawal };
  }

  async history(applicationId: string, draftId: string) {
    const revisions = await this.requireDraft(applicationId, draftId);
    const withdrawal = await this.deps.drafts.withdrawal(
      applicationId,
      draftId,
    );
    return { revisions, withdrawal };
  }

  private async requireDraft(applicationId: string, draftId: string) {
    const revisions = await this.deps.drafts.history(applicationId, draftId);
    if (revisions.length === 0)
      throw new PaidMediaDraftNotFoundError("Paid-media draft was not found");
    return revisions;
  }

  private async replay(
    applicationId: string,
    requestId: string,
    requestSha256: string,
  ): Promise<PaidMediaDraftRevision | null> {
    const existing = await this.deps.drafts.findRequest(
      applicationId,
      requestId,
    );
    if (!existing) return null;
    if (
      existing.kind !== "revision" ||
      existing.requestSha256 !== requestSha256
    )
      throw new PaidMediaDraftConflictError(
        "requestId was already used with different input",
      );
    return existing.revision;
  }

  private async evaluateEligible(
    applicationId: string,
    spec: PaidMediaDraftSpec,
    actorId: string,
  ): Promise<Evaluation & { budgetQuote: BudgetQuote }> {
    const evaluation = await this.evaluate(applicationId, spec);
    const { simulation, budgetQuote } = evaluation;
    if (simulation.decision === "rejected" || !budgetQuote) {
      this.deps.logger.warn(
        {
          eventType: "paid_media.draft_rejected",
          applicationId,
          companyId: evaluation.companyId,
          bindingId: spec.bindingId,
          campaignId: spec.campaignId,
          reasonCodes: simulation.reasonCodes,
          simulationSha256: simulation.digest,
          actor: actorId,
        },
        "Paid-media draft rejected by readiness or spend policy",
      );
      throw new PaidMediaDraftRejectedError(simulation);
    }
    return { ...evaluation, budgetQuote };
  }

  private async evaluate(
    applicationId: string,
    spec: PaidMediaDraftSpec,
  ): Promise<Evaluation> {
    const now = this.now();
    const hydration = await this.deps.drafts.hydrate(applicationId, {
      campaignId: spec.campaignId,
      experimentId: spec.experimentId,
      assetIds: spec.creatives.map((creative) => creative.assetId),
      seriesIds: [spec.primaryMetricSeriesId, ...spec.guardrailMetricSeriesIds],
    });
    // Application-scoped lookups: another application's rows are absent.
    if (!hydration.application)
      throw new PaidMediaDraftNotFoundError("Application was not found");
    const binding = await this.deps.bindings.getBinding(
      applicationId,
      spec.bindingId,
    );
    if (!binding)
      throw new PaidMediaDraftNotFoundError("Paid-media binding was not found");
    if (!hydration.campaign)
      throw new PaidMediaDraftNotFoundError("Campaign was not found");

    const readiness: PaidMediaDraftReasonCode[] = [];
    const active = hydration.application.status === "active";
    if (!active) readiness.push("application_inactive");
    if (!binding.enabled) readiness.push("binding_disabled");
    if (TERMINAL_CAMPAIGN.has(hydration.campaign.status))
      readiness.push("campaign_terminal");
    if (spec.experimentId && !hydration.experimentInCampaign)
      readiness.push("experiment_not_in_campaign");

    for (const creative of spec.creatives) {
      const stored = hydration.creatives.find(
        (item) => item.assetId === creative.assetId,
      );
      if (!stored) readiness.push("creative_not_found");
      else if (
        !APPROVED_ASSET.has(stored.status) ||
        stored.latestApprovalStatus !== "approved"
      )
        readiness.push("creative_not_approved");
      else if (stored.contentSha256 !== creative.contentSha256)
        readiness.push("creative_stale");
    }

    const configuration = ApplicationConfigurationSchema.safeParse(
      hydration.application.configuration,
    );
    const hosts = configuration.success
      ? [
          configuration.data.hosts.primary,
          ...configuration.data.hosts.additional,
        ]
      : [];
    if (!hosts.includes(new URL(spec.landingUrl).hostname))
      readiness.push("destination_not_allowed");
    const contract = configuration.success
      ? configuration.data.analytics.posthogEventSchema
      : undefined;
    if (!contract) readiness.push("measurement_contract_missing");
    else if (!contract.events.includes(spec.conversionEvent))
      readiness.push("conversion_definition_missing");

    const seriesIds = [
      spec.primaryMetricSeriesId,
      ...spec.guardrailMetricSeriesIds,
    ];
    if (
      seriesIds.some(
        (id) => !hydration.metrics.some((metric) => metric.seriesId === id),
      )
    )
      readiness.push("metric_not_found");
    const baseline = hydration.metrics.find(
      (metric) => metric.seriesId === spec.primaryMetricSeriesId,
    );
    if (baseline) {
      if (!baseline.latestNormalizedAt || !baseline.latestFreshUntil)
        readiness.push("baseline_missing");
      else if (
        Date.parse(baseline.latestFreshUntil) < now.getTime() ||
        now.getTime() - Date.parse(baseline.latestNormalizedAt) >
          this.policy.baselineMaxAgeHours * 3_600_000
      )
        readiness.push("baseline_stale");
    }

    const reconciliation = await this.reconciliation(
      applicationId,
      binding,
      now,
    );
    if (reconciliation.currencyMismatch) readiness.push("currency_mismatch");
    const dimensions = {
      applicationId,
      agentId: paidMediaBudgetAgentId,
      experimentId: spec.experimentId,
      toolId: paidMediaBudgetToolId(binding.upstreamProvider),
    };
    // The quote is a non-reserving snapshot and requires an active application.
    const budgetQuote = active
      ? await this.deps.budgets.quote(
          dimensions,
          this.policy.budgetQuoteTtlSeconds,
        )
      : null;
    const semantics =
      PAID_MEDIA_SPEND_SEMANTICS[spec.spendSemanticsRevision] ?? null;

    const simulation = simulatePaidMediaSpend({
      now: now.toISOString(),
      applicationId,
      experimentId: spec.experimentId,
      bindingCurrency: binding.currency,
      draftCurrency: spec.currency,
      reportingTimezone: binding.reportingTimezone,
      startsAt: spec.startsAt,
      endsAt: spec.endsAt,
      dailyBudgetMicros: spec.dailyBudgetMicros,
      lifetimeBudgetMicros: spec.lifetimeBudgetMicros,
      maxAuthorizedSpendMicros: spec.maxAuthorizedSpendMicros,
      semantics:
        semantics?.provider === binding.upstreamProvider ? semantics : null,
      bindingMonthlyCeilingMicros: String(binding.monthlySpendCeilingMicros),
      reconciliation: reconciliation.facts,
      reconciliationMaxAgeHours: this.policy.reconciliationMaxAgeHours,
      allowPartialReconciliation: this.policy.allowPartialReconciliation,
      budget: budgetQuote,
      budgetAgentId: dimensions.agentId,
      budgetToolId: dimensions.toolId,
      readiness,
      assumptions: spec.assumptions,
      killConditions: spec.killConditions,
    });
    const providerDraftReadiness = assessPaidMediaProviderDraft({
      provider: binding.upstreamProvider,
      accountId: binding.providerAccountId,
      campaignName: hydration.campaign.name,
      appleAppId: configuration.success
        ? configuration.data.stores.appleAppId
        : null,
      localDraftEligible: simulation.decision === "eligible",
      spec,
    });
    return {
      spec,
      companyId: hydration.application.companyId,
      binding,
      budgetQuote,
      simulation,
      providerDraftReadiness,
      evaluatedAt: now.toISOString(),
    };
  }

  /**
   * Month-to-date spend from the latest-valid reconciliation projection in
   * the binding timezone. Today's partial snapshot counts (conservative);
   * any earlier day without a closed report with a spend value is incomplete.
   */
  private async reconciliation(
    applicationId: string,
    binding: PaidMediaBinding,
    now: Date,
  ): Promise<{
    facts: PaidMediaReconciliationFacts | null;
    currencyMismatch: boolean;
  }> {
    const today = localDate(now, binding.reportingTimezone);
    if (!today) return { facts: null, currencyMismatch: false };
    const monthStart = `${today.slice(0, 7)}-01`;
    // The previous day lets freshness be judged on the first of the month.
    const revisions = await this.deps.bindings.latestRevisions(
      applicationId,
      binding.id,
      addDays(monthStart, -1),
      today,
    );
    if (revisions.length === 0) return { facts: null, currencyMismatch: false };
    const month = revisions.filter((item) => item.reportDate >= monthStart);
    const complete = new Set(
      month
        .filter(
          (item) =>
            item.reportState === "closed" &&
            (item.noData || item.spendMicros !== null),
        )
        .map((item) => item.reportDate),
    );
    let incompleteDays = 0;
    for (let day = monthStart; day < today; day = addDays(day, 1))
      if (!complete.has(day)) incompleteDays += 1;
    return {
      facts: {
        latestCollectedAt: revisions
          .map((item) => item.collectedAt)
          .reduce((latest, item) => (item > latest ? item : latest)),
        monthToDateSpendMicros: month
          .reduce((total, item) => total + BigInt(item.spendMicros ?? "0"), 0n)
          .toString(),
        incompleteDays,
      },
      currencyMismatch: revisions.some(
        (item) => item.currency !== binding.currency,
      ),
    };
  }

  private revisionInput(
    applicationId: string,
    requestId: string,
    requestSha256: string,
    evaluation: Evaluation & { budgetQuote: BudgetQuote },
    actorId: string,
  ) {
    return {
      applicationId,
      companyId: evaluation.companyId,
      requestId,
      requestSha256,
      ...authority(evaluation.binding),
      spec: evaluation.spec,
      simulation: evaluation.simulation,
      policyRevision: this.policy.revision,
      budgetQuote: evaluation.budgetQuote,
      evaluatedAt: evaluation.evaluatedAt,
      createdBy: actorId,
    };
  }

  private async recordRevision(
    eventType: string,
    evaluation: Evaluation,
    result: { revision: PaidMediaDraftRevision; replayed: boolean },
    actorId: string,
  ) {
    // A concurrent identical request may win the store race; one event only.
    if (result.replayed) return;
    await this.deps.audit({
      eventType,
      message:
        "Paid-media draft revision recorded (local draft, no provider call)",
      applicationId: result.revision.applicationId,
      companyId: evaluation.companyId,
      actor: { kind: "human", id: actorId },
      metadata: {
        draftId: result.revision.draftId,
        revisionId: result.revision.revisionId,
        revision: result.revision.revision,
        bindingId: result.revision.bindingId,
        campaignId: result.revision.campaignId,
        effectiveWorstCaseSpendMicros:
          evaluation.simulation.effectiveWorstCaseSpendMicros,
        delivering: evaluation.simulation.delivering,
        simulationSha256: evaluation.simulation.digest,
      },
    });
  }
}

function authority(binding: PaidMediaBinding) {
  return {
    upstreamProvider: binding.upstreamProvider,
    accountIdentity: binding.accountIdentity,
    currency: binding.currency,
    reportingTimezone: binding.reportingTimezone,
  };
}
