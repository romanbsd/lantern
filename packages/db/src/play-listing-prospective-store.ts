import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  EvidenceIdSchema,
  IdempotencyKeySchema,
  ExperimentSchema,
  HypothesisSchema,
  ObservationSchema,
  OpportunitySchema,
  PlayListingObservationPlanReadSchema,
  type PlayListingObservationPlan,
  type StoreListingProposal,
} from "@lantern/contracts";
import { planProspectiveListingIntent } from "@lantern/core";
import type { Sql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import {
  deriveIdempotentEvidenceId,
  recordEvidenceInTransaction,
} from "./evidence-store.js";
import { PostgresLifecycleStore } from "./lifecycle-store.js";
import { PostgresStoreListingStore } from "./store-listing-store.js";

const source = "growth-mission.prospective-listing-intent.v1";
const readSchema =
  PlayListingObservationPlanReadSchema.shape.prospective.unwrap();
type ProspectiveRead = NonNullable<
  ReturnType<typeof PlayListingObservationPlanReadSchema.parse>["prospective"]
>;
type Context = Awaited<
  ReturnType<PostgresPlayListingProspectiveStore["context"]>
>;

/** Local preparation only. Canonical lifecycle/listing services own every draft mutation. */
export class PostgresPlayListingProspectiveStore {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async context(
    protocolId: string,
    protocol: PlayListingObservationPlan,
    history: readonly PlayListingObservationPlan[],
    claims: readonly string[],
  ) {
    const snapshot = await new PostgresStoreListingStore(
      this.sql,
    ).latestSnapshot(
      protocol.applicationId,
      "google_play",
      protocol.packageName,
    );
    const description =
      snapshot?.content.localizations.find(
        (l) => l.locale === snapshot.content.defaultLocale,
      )?.shortDescription ?? null;
    const candidate = planProspectiveListingIntent({
      protocolId,
      protocol,
      history,
      verifiedClaims: claims,
      currentShortDescription: description,
      preparedAt: this.now().toISOString(),
    });
    // First-writer time is retained separately from semantic identity.
    const facts = Object.fromEntries(
      Object.entries(candidate).filter(([key]) => key !== "preparedAt"),
    );
    const baseHash = snapshot ? canonicalSha256(snapshot.content) : null;
    const key = canonicalSha256({ facts, baseHash });
    const seedId = deriveIdempotentEvidenceId(
      protocol.applicationId,
      `${source}.seed`,
      key,
    );
    return {
      protocol,
      candidate,
      snapshot,
      baseHash,
      key,
      seedId,
      decisionId: deriveIdempotentEvidenceId(
        protocol.applicationId,
        source,
        key,
      ),
      experimentId: deriveIdempotentEvidenceId(
        protocol.applicationId,
        `${source}.experiment`,
        key,
      ),
      facts,
    };
  }

  private async activeExperimentId(applicationId: string) {
    const [row] = await this.sql<
      Array<{ id: string }>
    >`SELECT experiment.id::text FROM experiments experiment JOIN applications app ON app.id = experiment.application_id WHERE app.id = ${applicationId} AND app.status = 'active' AND experiment.specification->>'primaryMetric' = 'store_listing_install_click_through_rate' AND experiment.status IN ('draft','approved','running','insufficient_data') ORDER BY experiment.created_at DESC, experiment.id DESC LIMIT 1`;
    return row?.id;
  }

  private envelope(
    context: Context,
    id: string,
    content: unknown,
    createdAt: string,
  ): Evidence {
    return parseCompanyDefinition<Evidence>("Evidence", {
      id,
      type: "evidence",
      schemaVersion: "1.0.0",
      applicationId: context.protocol.applicationId,
      companyId: context.protocol.companyId,
      createdAt,
      createdBy: { kind: "service", id: "growth-mission" },
      traceId: context.seedId,
      causationId: null,
      correlationId: null,
      source,
      observedAt: context.protocol.windowEnd,
      content,
      contentSha256: canonicalSha256(content),
      confidence: 0,
      sensitivity: "internal",
      provenance: [
        {
          kind: "evidence",
          source: context.candidate.sourceProtocolId,
          observedAt: context.protocol.windowEnd,
          contentSha256: canonicalSha256(context.protocol),
          revision: context.protocol.revision,
        },
      ],
    });
  }

  async prepare(
    protocolId: string,
    protocol: PlayListingObservationPlan,
    history: readonly PlayListingObservationPlan[],
    claims: readonly string[],
  ) {
    const ctx = await this.context(protocolId, protocol, history, claims);
    const active = await this.activeExperimentId(protocol.applicationId);
    if (active && active !== ctx.experimentId)
      return { activeIntentExperimentId: active };
    // Envelope creation time is first-writer time; identical content replay returns
    // that original timestamp, keeping partial local preparation safely resumable.
    const seed = await this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${protocol.applicationId}:prospective:${ctx.seedId}`}, 0))`;
      const content = { facts: ctx.facts, baseContentSha256: ctx.baseHash };
      const [existing] = await tx<
        Array<{
          content: unknown;
          content_sha256: string;
          company_id: string;
          source: string;
          created_at: Date;
        }>
      >`SELECT content, content_sha256, company_id::text, source, created_at FROM evidence_records WHERE application_id = ${protocol.applicationId} AND id = ${ctx.seedId}`;
      if (existing) {
        if (
          existing.company_id !== protocol.companyId ||
          existing.source !== source ||
          canonicalSha256(existing.content) !== existing.content_sha256 ||
          existing.content_sha256 !== canonicalSha256(content)
        )
          throw new Error(
            "Prospective seed replay has conflicting scope or content",
          );
        return { id: ctx.seedId, createdAt: existing.created_at.toISOString() };
      }
      return recordEvidenceInTransaction(
        tx,
        this.envelope(ctx, ctx.seedId, content, this.now().toISOString()),
      );
    });
    const { status, ...fields } = ctx.candidate;
    let listingProposalId: string | null = null;
    let experimentId: string | null = null;
    if (
      status === "ready_to_prepare" &&
      ctx.snapshot &&
      ctx.candidate.targetShortDescription
    ) {
      const lifecycle = new PostgresLifecycleStore(this.sql);
      const id = (kind: string) =>
        deriveIdempotentEvidenceId(
          protocol.applicationId,
          `${source}.${kind}`,
          ctx.key,
        );
      const observation = ObservationSchema.parse({
        id: id("observation"),
        applicationId: protocol.applicationId,
        sourceType: "operator",
        observedAt: seed.createdAt,
        statement: `Operator-attested intent baseline: ${ctx.candidate.baselineDays.toString()} eligible reporting days and ${ctx.candidate.visitorDays} visitor-days. Visitor-days are not period-unique users.`,
        evidenceIds: [protocolId, seed.id],
        confidence: 0,
      });
      await lifecycle.createObservation(observation, { idempotent: true });
      const { opportunity } = await lifecycle.ensureOpportunityCandidate(
        OpportunitySchema.parse({
          id: id("opportunity"),
          applicationId: protocol.applicationId,
          observedAt: seed.createdAt,
          observationIds: [observation.id],
          audience: "Unfiltered Google Play listing intent population",
          topic: "Verified benefit ordering",
          whyNow: ctx.candidate.rationale,
          productConnection:
            "Use only the application's confirmed positioning claims.",
          suggestedHypothesis: ctx.candidate.hypothesis,
          estimatedHalfLifeDays: 28,
          confidence: 0,
          risk: "low",
          derivation: {
            method: "deterministic",
            ruleId: source,
            ruleVersion: "1",
            deduplicationKey: ctx.key,
            cooldownUntil: new Date(
              Date.parse(seed.createdAt) + 28 * 86_400_000,
            ).toISOString(),
          },
        }),
      );
      const hypothesis = await lifecycle.createHypothesis(
        HypothesisSchema.parse({
          id: id("hypothesis"),
          applicationId: protocol.applicationId,
          opportunityIds: [opportunity.id],
          statement: ctx.candidate.hypothesis,
          falsificationCondition: ctx.candidate.failureConditions.join(" "),
          audience: opportunity.audience,
          confidence: 0,
          createdAt: seed.createdAt,
        }),
        { idempotent: true },
      );
      const listings = new PostgresStoreListingStore(this.sql);
      const [existing] = await this.sql<
        Array<{ id: string }>
      >`SELECT id::text FROM store_listing_proposals WHERE application_id = ${protocol.applicationId} AND request_id = ${ctx.key}`;
      let proposal: StoreListingProposal;
      if (existing) {
        proposal = await listings.requireProposal(
          protocol.applicationId,
          existing.id,
        );
        const base = await listings.requireSnapshot(
          protocol.applicationId,
          proposal.baseSnapshotId,
        );
        if (
          canonicalSha256(base.content) !== ctx.baseHash ||
          proposal.targetContent.localizations.find(
            (l) => l.locale === proposal.targetContent.defaultLocale,
          )?.shortDescription !== ctx.candidate.targetShortDescription
        )
          throw new Error(
            "Prospective listing replay changed its semantic intent",
          );
      } else {
        proposal = await listings.createProposal(
          protocol.applicationId,
          {
            requestId: IdempotencyKeySchema.parse(ctx.key),
            platform: "google_play",
            externalAppId: protocol.packageName,
            expectedBaseRevisionSha256: ctx.snapshot.revisionSha256,
            evidenceIds: [
              ...new Set([...ctx.snapshot.evidenceIds, protocolId, seed.id]),
            ].map((id) => EvidenceIdSchema.parse(id)),
            opportunityIds: [opportunity.id],
            targetContent: {
              ...ctx.snapshot.content,
              localizations: ctx.snapshot.content.localizations.map((l) =>
                l.locale === ctx.snapshot?.content.defaultLocale
                  ? {
                      ...l,
                      shortDescription: ctx.candidate.targetShortDescription,
                    }
                  : l,
              ),
            },
          },
          "growth-mission",
        );
      }
      listingProposalId = proposal.id;
      const experiment = await lifecycle.createExperiment(
        this.experiment(ctx, hypothesis.id, proposal.id, seed.createdAt),
        {
          type: "system",
          id: "growth-mission",
          requestId: ctx.experimentId,
        },
        { idempotent: true },
      );
      experimentId = experiment.id;
    }
    const decision = readSchema.shape.decision.parse({
      ...fields,
      preparedAt: seed.createdAt,
      status: status === "ready_to_prepare" ? "draft_prepared" : status,
      listingProposalId,
      experimentId,
    });
    await this.sql.begin((tx) =>
      recordEvidenceInTransaction(
        tx,
        this.envelope(ctx, ctx.decisionId, decision, seed.createdAt),
      ),
    );
    return this.readContext(ctx);
  }

  private experiment(
    ctx: Context,
    hypothesisId: string,
    proposalId: string,
    createdAt: string,
  ) {
    return ExperimentSchema.parse({
      id: ctx.experimentId,
      applicationId: ctx.protocol.applicationId,
      hypothesisId,
      title: "Prospective verified-wording intent observation",
      status: "draft",
      audience:
        "Operator-attested unfiltered Google Play listing intent population",
      channel: "google_play",
      message: ctx.candidate.targetShortDescription,
      mechanism: `Review listing proposal ${proposalId}; source intent protocol ${ctx.candidate.sourceProtocolId}; preparation evidence ${ctx.seedId}. Compare median daily ratios; not period-unique CTR or causal acquisitions. A compatible intent measurement plan must be bound before separate approval and launch.`,
      assetIds: [],
      primaryMetric: "store_listing_install_click_through_rate",
      baseline: ctx.candidate.baseline,
      target: ctx.candidate.target,
      minimumSample: 100,
      timeboxDays: 28,
      budgetLimitMicros: "0",
      autonomyLevel: "L1",
      guardrails: [
        ...ctx.candidate.assumptions,
        ...ctx.candidate.failureConditions,
        "The 100-sample guard counts visitor-days, never period-unique users; no statistical power or significance is estimated.",
        "Require complete prospective 28-day coverage and a separate exact approval/binding; leave the original acquisition experiment unchanged.",
      ],
      result: null,
      confidence: null,
      decision: "pending",
      learning: null,
      createdAt,
      updatedAt: createdAt,
    });
  }

  async read(
    protocolId: string,
    protocol: PlayListingObservationPlan,
    history: readonly PlayListingObservationPlan[],
    claims: readonly string[],
  ) {
    return this.readContext(
      await this.context(protocolId, protocol, history, claims),
    );
  }

  private async readContext(ctx: Context): Promise<{
    prospective?: ProspectiveRead;
    activeIntentExperimentId?: string;
  }> {
    const active = await this.activeExperimentId(ctx.protocol.applicationId);
    if (active && active !== ctx.experimentId)
      return { activeIntentExperimentId: active };
    const [row] = await this.sql<
      Array<{
        content: unknown;
        content_sha256: string;
        company_id: string;
        created_at: Date;
      }>
    >`SELECT content, content_sha256, company_id::text, created_at FROM evidence_records WHERE application_id = ${ctx.protocol.applicationId} AND id = ${ctx.decisionId} AND source = ${source}`;
    if (!row) return {};
    const decision = readSchema.shape.decision.parse(row.content);
    const { status, ...fields } = ctx.candidate;
    const expected = {
      ...fields,
      preparedAt: row.created_at.toISOString(),
      status: status === "ready_to_prepare" ? "draft_prepared" : status,
      listingProposalId: decision.listingProposalId,
      experimentId: decision.experimentId,
    };
    if (
      row.company_id !== ctx.protocol.companyId ||
      canonicalSha256(decision) !== row.content_sha256 ||
      canonicalSha256(expected) !== row.content_sha256
    )
      throw new Error("Prospective evidence scope or immutable input mismatch");
    if (decision.status === "draft_prepared") {
      if (!decision.experimentId || !decision.listingProposalId)
        throw new Error("Prospective draft links are missing");
      const [experiment] = await this.sql<
        Array<{ specification: unknown }>
      >`SELECT specification FROM experiments WHERE application_id = ${ctx.protocol.applicationId} AND id = ${decision.experimentId}`;
      const stored = ExperimentSchema.parse(experiment?.specification);
      const expectedExperiment = this.experiment(
        ctx,
        deriveIdempotentEvidenceId(
          ctx.protocol.applicationId,
          `${source}.hypothesis`,
          ctx.key,
        ),
        decision.listingProposalId,
        decision.preparedAt,
      );
      const frozen = (value: typeof stored) =>
        Object.fromEntries(
          Object.entries(value).filter(
            ([key]) =>
              ![
                "status",
                "result",
                "confidence",
                "decision",
                "learning",
                "updatedAt",
                "storeConversionPlan",
                "storeConversionReadout",
                "listingIntentPlan",
                "listingIntentReadout",
              ].includes(key),
          ),
        );
      if (
        canonicalSha256(frozen(stored)) !==
        canonicalSha256(frozen(expectedExperiment))
      )
        throw new Error("Prospective experiment changed its frozen criteria");
      const listing = await new PostgresStoreListingStore(
        this.sql,
      ).requireProposal(ctx.protocol.applicationId, decision.listingProposalId);
      const base = await new PostgresStoreListingStore(
        this.sql,
      ).requireSnapshot(ctx.protocol.applicationId, listing.baseSnapshotId);
      if (
        canonicalSha256(base.content) !== ctx.baseHash ||
        listing.targetContent.localizations.find(
          (l) => l.locale === listing.targetContent.defaultLocale,
        )?.shortDescription !== decision.targetShortDescription
      )
        throw new Error(
          "Prospective listing binding no longer matches its evidence",
        );
    } else if (decision.experimentId || decision.listingProposalId)
      throw new Error(
        "Incomplete prospective recommendation cannot claim a draft",
      );
    return {
      prospective: readSchema.parse({ evidenceId: ctx.decisionId, decision }),
    };
  }
}
