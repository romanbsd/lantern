import type { Sql } from "postgres";
import { createHash } from "node:crypto";
import {
  ExperimentSchema,
  GooglePlayPublicationActionRequestSchema,
  GooglePlayPublicationEvidenceContentSchema,
  GooglePlayPublicationResultSchema,
  StoreConversionReadoutSchema,
  StoreListingContentSchema,
  googlePlayMcpProvider,
  googlePlayMcpAdapterRevision,
  parseGooglePlayCloudStorageAccountIdentity,
  type Experiment,
  type StoreConversionReadout,
  type StoreConversionReportingCoverage,
} from "@lantern/contracts";
import {
  storeListingContentSha256,
  storeListingRevisionSha256,
} from "@lantern/core";
import { canonicalSha256 } from "./canonical-json.js";
import {
  appendLifecycleEvent,
  type LifecycleActor,
} from "./lifecycle-store.js";

export class StoreConversionReadoutError extends Error {
  override readonly name = "StoreConversionReadoutError";
}

export type PublicationProof = NonNullable<
  StoreConversionReadout["publication"]
> & {
  requestSha256: string;
  packageName: string;
  resultingRevisionSha256: string;
  bindingPrecededApproval: boolean;
};

type DailyRow = {
  id: string;
  value: string;
  series_id: string;
  metric: string;
  unit: string;
  window_start: Date;
  window_end: Date;
  raw_artifact_id: string;
  normalization_revision: string;
  normalized_at: Date;
  fresh_until: Date;
  provider: string;
};

type ReportingCursorRow = {
  connection_id: string;
  account_identity: string;
  cursor_id: string | null;
  cursor: unknown;
  cursor_sha256: string | null;
  last_attempt_at: Date | null;
  last_attempt_status: string | null;
  last_attempt_error_code: string | null;
  last_success_at: Date | null;
};

type ReportingArtifactRow = {
  id: string;
  content: string | null;
  content_sha256: string;
  collected_at: Date;
};

const DAY_MS = 86_400_000;
const RATIO_SCALE = 1_000_000_000_000n;

export class PostgresStoreConversionReadoutStore {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async advanceForApplication(
    rawApplicationId: string,
    actor: LifecycleActor,
  ): Promise<Experiment[]> {
    const applicationId = uuid(rawApplicationId, "application");
    const rows = await this.sql<Array<{ id: string }>>`
      SELECT id::text FROM experiments
       WHERE application_id = ${applicationId}
         AND specification #>> '{storeConversionPlan,method}' = 'observed_store_conversion_pre_post'
         AND specification #>> '{storeConversionPlan,binding}' IS NOT NULL
         AND status NOT IN ('retired', 'won', 'lost', 'scaled')
       ORDER BY id
    `;
    const experiments: Experiment[] = [];
    for (const row of rows)
      experiments.push(await this.advance(applicationId, row.id, actor));
    return experiments;
  }

  async advance(
    rawApplicationId: string,
    rawExperimentId: string,
    actor: LifecycleActor,
  ): Promise<Experiment> {
    const applicationId = uuid(rawApplicationId, "application");
    const experimentId = uuid(rawExperimentId, "experiment");
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const [row] = await tx<
        Array<{ specification: unknown; company_id: string }>
      >`
      SELECT experiment.specification, application.company_id::text
      FROM experiments experiment
      JOIN applications application ON application.id = experiment.application_id
      WHERE experiment.application_id = ${applicationId} AND experiment.id = ${experimentId}
      FOR UPDATE OF experiment
      `;
      if (!row)
        throw new StoreConversionReadoutError(
          "Experiment not found in application",
        );
      const experiment = ExperimentSchema.parse(row.specification);
      if (
        experiment.applicationId !== applicationId ||
        experiment.id !== experimentId
      )
        throw new StoreConversionReadoutError(
          "Experiment scope does not match its row",
        );
      const plan = experiment.storeConversionPlan;
      if (!plan?.binding)
        throw new StoreConversionReadoutError(
          "Observed conversion plan is not bound",
        );

      const previous = experiment.storeConversionReadout
        ? StoreConversionReadoutSchema.parse(experiment.storeConversionReadout)
        : null;

      const bindingTarget = plan.binding.publicationTarget;
      const now = this.now();
      let readout: StoreConversionReadout;
      if (!bindingTarget) {
        readout = waitingReadout(
          plan.planSha256,
          plan.binding.requestId,
          "blocked",
          "This legacy binding has no frozen listing target; it cannot be tracked automatically.",
        );
      } else if (bindingTarget.reportingGraceDays !== 7) {
        readout = waitingReadout(
          plan.planSha256,
          plan.binding.requestId,
          "blocked",
          "This binding has no frozen reporting-grace policy; it cannot be tracked automatically.",
        );
      } else {
        const publication = await findPublicationProof(
          tx,
          applicationId,
          bindingTarget,
          plan.binding.boundAt,
          now,
          previous,
        );
        if (publication.kind === "none") {
          readout = waitingReadout(
            plan.planSha256,
            plan.binding.requestId,
            publication.ambiguous ? "blocked" : "waiting_publication",
            publication.ambiguous
              ? "A publication attempt needs reconciliation before tracking can start."
              : null,
          );
        } else {
          if (!publication.proof.bindingPrecededApproval) {
            readout = waitingReadout(
              plan.planSha256,
              plan.binding.requestId,
              "blocked",
              "The plan was not bound before publication approval; no observation window may be started retroactively.",
            );
          } else if (
            previous?.status === "completed" &&
            previous.publication?.publicEvidenceId !== undefined &&
            previous.publication.publicEvidenceId ===
              publication.proof.publicEvidenceId &&
            previous.publication.publishedAt === publication.proof.publishedAt
          ) {
            return experiment;
          } else {
            const fixedWindow = makeWindow(
              publication.proof.publishedAt,
              plan.durationDays,
              bindingTarget.reportingGraceDays,
            );
            const horizonClosed =
              now.getTime() >= Date.parse(fixedWindow.endExclusive);
            const reportingDeadlineReached =
              now.getTime() >= Date.parse(fixedWindow.reportingDeadlineAt);
            const mutationState = await conflictingMutationState(
              tx,
              applicationId,
              bindingTarget.externalAppId,
              publication.proof.externalActionId,
              publication.proof.publishedAt,
              fixedWindow.endExclusive,
            );
            const snapshotConflict = await hasSnapshotConflict(
              tx,
              applicationId,
              bindingTarget.externalAppId,
              bindingTarget.targetContentSha256,
              bindingTarget.baseSnapshotId,
              publication.proof.publishedAt,
              fixedWindow.endExclusive,
            );
            const days = await loadDailySeries(
              tx,
              applicationId,
              fixedWindow.startDay,
              fixedWindow.endExclusive,
              now,
            );
            const missingDays = listMissingDays(
              fixedWindow.startDay,
              plan.durationDays,
              days,
            );
            const loadedReportingCoverage = await loadReportingCoverage(
              tx,
              applicationId,
              row.company_id,
              bindingTarget.externalAppId,
              fixedWindow.startDay,
              plan.durationDays,
              now,
            );
            const reportingCoverage = stableReportingCoverageTimestamp(
              previous?.reportingCoverage,
              loadedReportingCoverage,
            );
            const aggregate = aggregateDays(days);
            const fresh = days.some((day) => day.freshUntil > now.getTime());
            const complete = missingDays.length === 0;
            const conflictingMutation = mutationState === "confounded";
            const unresolvedMutation = mutationState === "unresolved";
            const confounded = conflictingMutation || snapshotConflict;
            const terminal =
              !unresolvedMutation &&
              horizonClosed &&
              (complete || reportingDeadlineReached || confounded);
            const outcome = terminal
              ? confounded ||
                !complete ||
                BigInt(aggregate?.visitors ?? "0") <
                  BigInt(plan.minimumVisitors)
                ? "inconclusive"
                : aggregate && ratioMeetsTarget(aggregate, plan.target)
                  ? "target_met"
                  : "target_not_met"
              : null;
            const blocker = unresolvedMutation
              ? "A same-package publication action is still executing or awaiting reconciliation; resolve its outcome before attributing this window."
              : confounded
                ? conflictingMutation
                  ? "A second publication or unresolved package mutation overlaps this fixed window."
                  : "A later listing snapshot has different normalized content from the approved target; inspect the changed locale and fields before interpreting this readout."
                : horizonClosed && !complete && !reportingDeadlineReached
                  ? `The fixed measurement window is complete; waiting for missing exports through ${fixedWindow.reportingDeadlineDay} UTC.`
                  : terminal && !complete
                    ? "The reporting deadline passed with one or more daily observations missing."
                    : terminal &&
                        BigInt(aggregate?.visitors ?? "0") <
                          BigInt(plan.minimumVisitors)
                      ? "The fixed window closed below the precommitted minimum visitor count."
                      : null;
            const publicationSummary = {
              proposalId: bindingTarget.proposalId,
              externalActionId: publication.proof.externalActionId,
              approvalId: publication.proof.approvalId,
              evidenceId: publication.proof.evidenceId,
              publicEvidenceId: publication.proof.publicEvidenceId,
              snapshotId: publication.proof.snapshotId,
              publishedAt: publication.proof.publishedAt,
            };
            const learning =
              outcome === null
                ? null
                : outcome === "inconclusive"
                  ? `Observed pre/post readout is inconclusive: ${blocker ?? "the complete fixed window or minimum sample was unavailable"} Untracked external changes remain an attribution limitation.`
                  : `Observed pre/post readout ${outcome === "target_met" ? "met" : "did not meet"} the precommitted conversion target. This is observational evidence, not a causal lift estimate; untracked external changes remain an attribution limitation.`;
            readout = StoreConversionReadoutSchema.parse({
              revision: 1,
              status: unresolvedMutation
                ? "blocked"
                : terminal
                  ? "completed"
                  : "collecting",
              planSha256: plan.planSha256,
              bindRequestId: plan.binding.requestId,
              publication: publicationSummary,
              window: {
                startDay: fixedWindow.startDay.slice(0, 10),
                endDay: fixedWindow.endExclusive.slice(0, 10),
                reportingDeadlineDay: fixedWindow.reportingDeadlineDay,
                durationDays: plan.durationDays,
              },
              days: days.map((day) => ({
                day: day.day,
                visitors: day.visitors,
                acquisitions: day.acquisitions,
                ratio: day.ratio,
                ratioSeriesId: day.ratioSeriesId,
                visitorsSeriesId: day.visitorsSeriesId,
                acquisitionsSeriesId: day.acquisitionsSeriesId,
                ratioObservationId: day.ratioObservationId,
                visitorsObservationId: day.visitorsObservationId,
                acquisitionsObservationId: day.acquisitionsObservationId,
                rawArtifactId: day.rawArtifactId,
              })),
              coveredDays: days.length,
              missingDays,
              aggregate,
              collectionFreshness:
                days.length === 0 ? "unknown" : fresh ? "fresh" : "stale",
              reportingCoverage,
              blocker,
              outcome,
              completedAt: terminal ? now.toISOString() : null,
              learning,
            });
          }
        }
      }

      if (previous && canonicalSha256(previous) === canonicalSha256(readout))
        return experiment;
      const updated = ExperimentSchema.parse({
        ...experiment,
        storeConversionReadout: readout,
        updatedAt: now.toISOString(),
      });
      await tx`
        UPDATE experiments SET specification = ${tx.json(updated)}, version = version + 1,
          updated_at = ${now.toISOString()}
         WHERE application_id = ${applicationId} AND id = ${experimentId}
      `;
      await appendLifecycleEvent(
        tx,
        applicationId,
        "experiment",
        experimentId,
        {
          event: "store_conversion_readout.advanced",
          readoutSha256: canonicalSha256(readout),
          planSha256: readout.planSha256,
          bindRequestId: readout.bindRequestId,
          publication: readout.publication,
          window: readout.window,
          coveredDays: readout.coveredDays,
          missingDays: readout.missingDays,
          outcome: readout.outcome,
          sourceObservationIds: readout.days.flatMap((day) => [
            day.ratioObservationId,
            day.visitorsObservationId,
            day.acquisitionsObservationId,
          ]),
          sourceArtifactIds: [
            ...new Set(readout.days.map((day) => day.rawArtifactId)),
          ],
          actor: { type: actor.type, id: actor.id },
        },
        "experiment.store_conversion_readout.advanced",
      );
      return updated;
    });
  }
}

export type FrozenTarget = {
  proposalId: string;
  targetContentSha256: string;
  baseSnapshotId: string;
  externalAppId: string;
  reportingGraceDays?: 7 | undefined;
};
export type PublicationAnchor = Pick<
  StoreConversionReadout,
  "status" | "publication"
> | null;

export async function findPublicationProof(
  tx: Sql,
  applicationId: string,
  target: FrozenTarget,
  boundAt: string,
  now: Date,
  previous: PublicationAnchor,
): Promise<
  | { kind: "proof"; proof: PublicationProof }
  | { kind: "none"; ambiguous: boolean }
> {
  const rows = await tx<
    Array<{
      id: string;
      idempotency_key: string;
      approval_id: string | null;
      causation_id: string | null;
      correlation_id: string | null;
      request: unknown;
      request_sha256: string;
      approved_request_sha256: string | null;
      status: string;
      response: unknown;
      completed_at: Date | null;
      approval_status: string | null;
      approval_request_sha256: string | null;
      binding_preceded_approval: boolean;
    }>
  >`
    SELECT action.id::text, action.idempotency_key, action.approval_id::text,
           action.causation_id::text, action.correlation_id::text, action.request,
           action.request_sha256, action.approved_request_sha256, action.status,
           action.response, action.completed_at, approval.status AS approval_status,
           approval.request_sha256 AS approval_request_sha256,
           approval.resolved_at > ${boundAt}::timestamptz AS binding_preceded_approval
      FROM external_actions action
      LEFT JOIN external_action_approvals approval
        ON approval.application_id = action.application_id
       AND approval.id = action.approval_id
       AND approval.external_action_id = action.id
     WHERE action.application_id = ${applicationId}
       AND action.action_type = 'store_listing.publish.google_play'
       AND action.request #>> '{proposal,id}' = ${target.proposalId}
     ORDER BY action.created_at, action.id
  `;
  if (rows.length === 0) return { kind: "none", ambiguous: false };
  if (rows.length !== 1) return { kind: "none", ambiguous: true };
  const row = rows.at(0);
  if (!row) return { kind: "none", ambiguous: false };
  if (row.status !== "succeeded")
    return {
      kind: "none",
      ambiguous: row.status === "executing" || row.status === "reconciling",
    };
  if (
    !row.approval_id ||
    row.approval_status !== "approved" ||
    !row.completed_at ||
    row.approved_request_sha256 !== row.request_sha256 ||
    row.approval_request_sha256 !== row.request_sha256 ||
    row.causation_id !== target.proposalId ||
    row.correlation_id !== target.proposalId
  )
    return { kind: "none", ambiguous: true };
  const request = GooglePlayPublicationActionRequestSchema.safeParse(
    row.request,
  );
  if (!request.success || canonicalSha256(request.data) !== row.request_sha256)
    return { kind: "none", ambiguous: true };
  const proposal = request.data.proposal;
  if (
    proposal.applicationId !== applicationId ||
    proposal.id !== target.proposalId ||
    proposal.platform !== "google_play" ||
    proposal.externalAppId !== target.externalAppId ||
    proposal.baseSnapshotId !== target.baseSnapshotId ||
    proposal.targetContentSha256 !== target.targetContentSha256 ||
    storeListingContentSha256(proposal.targetContent) !==
      target.targetContentSha256 ||
    request.data.packageName !== target.externalAppId
  )
    return { kind: "none", ambiguous: true };
  const response = asRecord(row.response);
  const publication = GooglePlayPublicationResultSchema.safeParse(
    response.publication,
  );
  if (
    !publication.success ||
    !publication.data.committed ||
    publication.data.proposalId !== target.proposalId ||
    publication.data.proposalContentSha256 !== target.targetContentSha256 ||
    publication.data.packageName !== target.externalAppId ||
    typeof response.evidenceId !== "string" ||
    typeof response.snapshotId !== "string" ||
    typeof response.resultingRevisionSha256 !== "string"
  )
    return { kind: "none", ambiguous: true };
  const evidenceId = response.evidenceId;
  const snapshotId = response.snapshotId;
  const evidenceRows = await tx<
    Array<{
      id: string;
      content: unknown;
      content_sha256: string;
      source: string;
      causation_id: string | null;
      provenance: unknown;
    }>
  >`
    SELECT id::text, content, content_sha256, source, causation_id::text, provenance
      FROM evidence_records
     WHERE application_id = ${applicationId} AND id = ${evidenceId}
  `;
  const evidence = evidenceRows[0];
  if (
    evidence?.source !== "aso:google_play:metadata_publication" ||
    evidence.causation_id !== row.id
  )
    return { kind: "none", ambiguous: true };
  const content = GooglePlayPublicationEvidenceContentSchema.safeParse(
    evidence.content,
  );
  const provenance = Array.isArray(evidence.provenance)
    ? evidence.provenance
    : [];
  if (
    !content.success ||
    canonicalSha256(content.data) !== evidence.content_sha256 ||
    content.data.proposalId !== target.proposalId ||
    content.data.proposalContentSha256 !== target.targetContentSha256 ||
    content.data.packageName !== target.externalAppId ||
    !content.data.committed ||
    !provenance.some((item) => {
      if (!item || typeof item !== "object") return false;
      const source = item as Record<string, unknown>;
      return (
        source.kind === "tool" &&
        source.source === googlePlayMcpProvider &&
        source.contentSha256 === canonicalSha256(publication.data) &&
        source.revision === googlePlayMcpAdapterRevision
      );
    })
  )
    return { kind: "none", ambiguous: true };
  const snapshotRows = await tx<
    Array<{
      id: string;
      request_id: string;
      source_revision: string;
      revision_sha256: string;
      content: unknown;
      collected_at: Date;
    }>
  >`
    SELECT id::text, request_id::text, source_revision, revision_sha256, content, collected_at
      FROM store_listing_snapshots
     WHERE application_id = ${applicationId} AND id = ${snapshotId}
       AND platform = 'google_play' AND external_app_id = ${target.externalAppId}
  `;
  const snapshot = snapshotRows[0];
  const snapshotEvidence = snapshot
    ? await tx<Array<{ evidence_id: string }>>`
        SELECT evidence_id::text FROM store_listing_snapshot_evidence
         WHERE application_id = ${applicationId} AND snapshot_id = ${snapshotId}
           AND evidence_id = ${evidenceId}
      `
    : [];
  if (
    snapshot?.request_id !== row.idempotency_key ||
    snapshot.source_revision !==
      `${googlePlayMcpAdapterRevision}:${row.request_sha256}` ||
    snapshot.revision_sha256 !== response.resultingRevisionSha256 ||
    storeListingContentSha256(
      StoreListingContentSchema.parse(snapshot.content),
    ) !== target.targetContentSha256 ||
    storeListingRevisionSha256({
      platform: "google_play",
      externalAppId: target.externalAppId,
      sourceRevision: snapshot.source_revision,
      content: StoreListingContentSchema.parse(snapshot.content),
    }) !== snapshot.revision_sha256 ||
    snapshotEvidence.length !== 1
  )
    return { kind: "none", ambiguous: true };
  // An edit commit/readback proves the mutation, not public availability. This
  // collector currently covers US/en only; unsupported targets remain waiting.
  const localization = proposal.targetContent.localizations[0];
  if (
    proposal.targetContent.localizations.length !== 1 ||
    proposal.targetContent.defaultLocale !== "en-US" ||
    localization?.locale !== "en-US"
  )
    return { kind: "none", ambiguous: false };
  type PublicRow = {
    id: string;
    observed_at: Date;
    content: unknown;
    content_sha256: string;
    provenance: unknown;
    created_by_kind: string;
    created_by_id: string;
  };
  const readPublic = async (id: string | null) => {
    const [candidate] = await tx<PublicRow[]>`
      SELECT evidence.id::text, evidence.observed_at, evidence.content,
             evidence.content_sha256, evidence.provenance,
             evidence.created_by_kind, evidence.created_by_id
      FROM evidence_records evidence
      JOIN applications app ON app.id=evidence.application_id AND app.company_id=evidence.company_id
      WHERE evidence.application_id=${applicationId}
        AND evidence.source=${`google-play-public:${target.externalAppId}:us:en`}
        AND evidence.sensitivity IN ('public','internal')
        AND evidence.observed_at > ${row.completed_at}
        AND evidence.observed_at <= ${now}
        AND (evidence.expires_at IS NULL OR evidence.expires_at > ${now})
        AND (${id}::uuid IS NULL OR evidence.id=${id}::uuid)
      ORDER BY evidence.observed_at DESC, evidence.created_at DESC, evidence.id DESC LIMIT 1`;
    if (!candidate) return null;
    const observed = asRecord(candidate.content);
    const provenance = Array.isArray(candidate.provenance)
      ? candidate.provenance
      : [];
    if (
      candidate.created_by_kind !== "service" ||
      candidate.created_by_id !== "public-play-collector" ||
      canonicalSha256(candidate.content) !== candidate.content_sha256 ||
      observed.kind !== "public_google_play_snapshot" ||
      observed.untrusted !== true ||
      observed.epistemicStatus !== "source_claim" ||
      observed.packageName !== target.externalAppId ||
      observed.country !== "us" ||
      observed.language !== "en" ||
      observed.url !==
        `https://play.google.com/store/apps/details?id=${encodeURIComponent(target.externalAppId)}&hl=en&gl=us` ||
      observed.title !== localization.name ||
      (localization.shortDescription !== null &&
        observed.summary !== localization.shortDescription) ||
      (localization.fullDescription !== null &&
        observed.description !== localization.fullDescription) ||
      !provenance.some((item: unknown) => {
        const source = asRecord(item);
        return (
          source.kind === "tool" &&
          source.source === "google-play-public" &&
          source.contentSha256 === candidate.content_sha256 &&
          source.observedAt === candidate.observed_at.toISOString()
        );
      })
    )
      return null;
    return candidate;
  };
  const anchor = previous?.publication?.publicEvidenceId
    ? await readPublic(previous.publication.publicEvidenceId)
    : null;
  // Preserve a genuinely public terminal receipt, but do not trust legacy
  // completed receipts backed only by a private mutation observation.
  const latest =
    previous?.status === "completed" && anchor
      ? anchor
      : await readPublic(null);
  const exposure = latest ? (anchor ?? latest) : null;
  if (!exposure) return { kind: "none", ambiguous: false };
  return {
    kind: "proof",
    proof: {
      proposalId: target.proposalId as PublicationProof["proposalId"],
      externalActionId: row.id,
      approvalId: row.approval_id,
      evidenceId: evidenceId as PublicationProof["evidenceId"],
      publicEvidenceId: exposure.id as PublicationProof["evidenceId"],
      snapshotId,
      publishedAt: exposure.observed_at.toISOString(),
      requestSha256: row.request_sha256,
      packageName: target.externalAppId,
      resultingRevisionSha256: snapshot.revision_sha256,
      bindingPrecededApproval: row.binding_preceded_approval,
    },
  };
}

export async function conflictingMutationState(
  tx: Sql,
  applicationId: string,
  packageName: string,
  ownActionId: string,
  publishedAt: string,
  endExclusive: string,
): Promise<"confounded" | "unresolved" | null> {
  const [state] = await tx<
    Array<{ has_confounded: boolean; has_unresolved: boolean }>
  >`
    SELECT
      COALESCE(bool_or(status = 'succeeded'), false) AS has_confounded,
      COALESCE(bool_or(status IN ('executing', 'reconciling')), false) AS has_unresolved
      FROM external_actions
     WHERE application_id = ${applicationId}
       AND action_type = 'store_listing.publish.google_play'
       AND id <> ${ownActionId}
       AND request->>'packageName' = ${packageName}
       AND created_at < ${endExclusive}::timestamptz
       AND (
         (status = 'succeeded'
           AND completed_at >= ${publishedAt}::timestamptz)
         OR status IN ('executing', 'reconciling')
       )
  `;
  if (state?.has_unresolved) return "unresolved";
  if (state?.has_confounded) return "confounded";
  return null;
}

export async function hasSnapshotConflict(
  tx: Sql,
  applicationId: string,
  packageName: string,
  approvedContentSha256: string,
  baseSnapshotId: string,
  publishedAt: string,
  endExclusive: string,
): Promise<boolean> {
  const rows = await tx<Array<{ content: unknown }>>`
    SELECT content FROM store_listing_snapshots
     WHERE application_id = ${applicationId}
       AND platform = 'google_play' AND external_app_id = ${packageName}
       AND id <> ${baseSnapshotId}
       AND collected_at >= ${publishedAt}::timestamptz
       AND collected_at < ${endExclusive}::timestamptz
  `;
  return rows.some((row) => {
    const parsed = StoreListingContentSchema.safeParse(row.content);
    if (
      !parsed.success ||
      canonicalSha256(row.content) !== canonicalSha256(parsed.data)
    )
      return true;
    return storeListingContentSha256(parsed.data) !== approvedContentSha256;
  });
}

async function loadDailySeries(
  tx: Sql,
  applicationId: string,
  startDay: string,
  endExclusive: string,
  now: Date,
  stream?: string,
): Promise<
  Array<StoreConversionReadout["days"][number] & { freshUntil: number }>
> {
  const rows = await tx<DailyRow[]>`
    SELECT observation.id::text, observation.value::text, observation.series_id::text,
           series.metric, series.unit, observation.window_start, observation.window_end,
           observation.raw_artifact_id::text, observation.normalization_revision,
           observation.normalized_at, observation.fresh_until, artifact.provider
      FROM metric_observations observation
      JOIN metric_series series
        ON series.application_id = observation.application_id
       AND series.id = observation.series_id
      JOIN raw_artifacts artifact
        ON artifact.application_id = observation.application_id
       AND artifact.id = observation.raw_artifact_id
      AND artifact.stream = series.stream
     WHERE observation.application_id = ${applicationId}
       AND series.provider = 'google-play-cloud-storage'
       AND artifact.provider = 'google-play-cloud-storage'
       AND series.dimensions = '{"store":"google_play"}'::jsonb
       AND series.metric IN ('store_listing_visitors', 'store_listing_acquisitions', 'store_listing_conversion_rate')
       AND observation.normalization_revision = 'google-play-cloud-storage-v4'
      AND (${stream ?? null}::text IS NULL OR series.stream = ${stream ?? null})
       AND observation.window_start >= ${startDay}::timestamptz
       AND observation.window_end <= ${endExclusive}::timestamptz
       AND observation.window_start = date_trunc('day', observation.window_start AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
       AND observation.window_end = observation.window_start + interval '24 hours'
       AND observation.window_end <= ${now.toISOString()}::timestamptz
     ORDER BY observation.window_start, observation.normalized_at DESC, observation.id DESC
  `;
  const byDayArtifact = new Map<string, Map<string, DailyRow[]>>();
  for (const row of rows) {
    const day = row.window_start.toISOString().slice(0, 10);
    const byArtifact = byDayArtifact.get(day) ?? new Map<string, DailyRow[]>();
    const artifactRows = byArtifact.get(row.raw_artifact_id) ?? [];
    artifactRows.push(row);
    byArtifact.set(row.raw_artifact_id, artifactRows);
    byDayArtifact.set(day, byArtifact);
  }
  const result: Array<
    StoreConversionReadout["days"][number] & { freshUntil: number }
  > = [];
  for (const [day, artifacts] of byDayArtifact) {
    const latestArtifactRows = [...artifacts.values()].sort(
      (left, right) =>
        Math.max(...right.map((item) => item.normalized_at.getTime())) -
        Math.max(...left.map((item) => item.normalized_at.getTime())),
    )[0];
    const tuples = (latestArtifactRows ? [latestArtifactRows] : [])
      .map((artifactRows) => {
        const byMetric = new Map<string, DailyRow>();
        for (const item of artifactRows) {
          if (!byMetric.has(item.metric)) byMetric.set(item.metric, item);
        }
        const visitors = byMetric.get("store_listing_visitors");
        const acquisitions = byMetric.get("store_listing_acquisitions");
        if (!visitors || !acquisitions) return null;
        const ratio = byMetric.get("store_listing_conversion_rate");
        if (
          (ratio && ratio.unit !== "ratio") ||
          visitors.unit !== "count" ||
          acquisitions.unit !== "count" ||
          (ratio &&
            ratio.window_start.getTime() !== visitors.window_start.getTime()) ||
          (ratio &&
            ratio.window_start.getTime() !==
              acquisitions.window_start.getTime()) ||
          (ratio &&
            ratio.window_end.getTime() !== visitors.window_end.getTime()) ||
          (ratio &&
            ratio.window_end.getTime() !== acquisitions.window_end.getTime()) ||
          !/^\d+$/.test(visitors.value) ||
          !/^\d+$/.test(acquisitions.value) ||
          BigInt(acquisitions.value) > BigInt(visitors.value)
        )
          return null;
        const visitorCount = BigInt(visitors.value);
        const acquisitionCount = BigInt(acquisitions.value);
        if (visitorCount === 0n && acquisitionCount !== 0n) return null;
        const expectedRatio =
          visitorCount === 0n
            ? null
            : roundedRatio(acquisitionCount, visitorCount);
        const observedRatio = ratio ? formatRatio(ratio.value) : null;
        if (
          visitorCount > 0n &&
          (!expectedRatio || observedRatio !== expectedRatio)
        )
          return null;
        if (visitorCount === 0n && ratio && observedRatio !== "0.000000000000")
          return null;
        return {
          day,
          visitors: visitors.value,
          acquisitions: acquisitions.value,
          ratio: ratio ? (expectedRatio ?? "0.000000000000") : null,
          ratioSeriesId: ratio?.series_id ?? null,
          visitorsSeriesId: visitors.series_id,
          acquisitionsSeriesId: acquisitions.series_id,
          ratioObservationId: ratio?.id ?? null,
          visitorsObservationId: visitors.id,
          acquisitionsObservationId: acquisitions.id,
          rawArtifactId: visitors.raw_artifact_id,
          freshUntil: Math.min(
            ...artifactRows.map((item) => item.fresh_until.getTime()),
          ),
          normalizedAt: Math.max(
            ...artifactRows.map((item) => item.normalized_at.getTime()),
          ),
        };
      })
      .filter((tuple): tuple is NonNullable<typeof tuple> => tuple !== null)
      .sort((a, b) => b.normalizedAt - a.normalizedAt);
    const chosen = tuples[0];
    if (chosen) {
      result.push({
        day: chosen.day,
        visitors: chosen.visitors,
        acquisitions: chosen.acquisitions,
        ratio: chosen.ratio,
        ratioSeriesId: chosen.ratioSeriesId,
        visitorsSeriesId: chosen.visitorsSeriesId,
        acquisitionsSeriesId: chosen.acquisitionsSeriesId,
        ratioObservationId: chosen.ratioObservationId,
        visitorsObservationId: chosen.visitorsObservationId,
        acquisitionsObservationId: chosen.acquisitionsObservationId,
        rawArtifactId: chosen.rawArtifactId,
        freshUntil: chosen.freshUntil,
      });
    }
  }
  return result.sort((a, b) => a.day.localeCompare(b.day));
}

async function loadReportingCoverage(
  tx: Sql,
  applicationId: string,
  companyId: string,
  packageName: string,
  startDay: string,
  durationDays: number,
  now: Date,
): Promise<StoreConversionReportingCoverage> {
  const rows = await tx<ReportingCursorRow[]>`
    SELECT connection.id::text AS connection_id,
      connection.account_identity,
      cursor.id::text AS cursor_id, cursor.cursor, cursor.cursor_sha256,
      cursor.last_attempt_at, cursor.status AS last_attempt_status,
      cursor.error_code AS last_attempt_error_code, cursor.last_success_at
    FROM integration_connections connection
    LEFT JOIN collection_cursors cursor
      ON cursor.application_id = connection.application_id
      AND cursor.company_id = connection.company_id
      AND cursor.provider = 'google-play-cloud-storage'
      AND cursor.stream = 'store.discovery.' || connection.id::text
    WHERE connection.application_id = ${applicationId}
      AND connection.company_id = ${companyId}
      AND connection.provider = 'google-play-cloud-storage'
    ORDER BY cursor.last_attempt_at DESC NULLS LAST, connection.id
  `;
  const scope = rows.find((row) => {
    try {
      return (
        parseGooglePlayCloudStorageAccountIdentity(row.account_identity)
          .packageName === packageName
      );
    } catch {
      return false;
    }
  });
  const cursorValue = isJsonRecord(scope?.cursor) ? scope.cursor : null;
  const validCursor = Boolean(
    scope?.cursor_id &&
    scope.cursor_sha256 &&
    cursorValue &&
    canonicalSha256(cursorValue) === scope.cursor_sha256 &&
    cursorValue.connectionId === scope.connection_id &&
    cursorValue.accountIdentity === scope.account_identity &&
    cursorValue.reportKind === "discovery",
  );
  const validScope = validCursor ? scope : undefined;
  const cursorId = validScope?.cursor_id ?? null;
  const discoveryStream = scope
    ? `store.discovery.${scope.connection_id}`
    : undefined;
  const canonicalDays = discoveryStream
    ? await loadDailySeries(
        tx,
        applicationId,
        "1970-01-01T00:00:00.000Z",
        `${now.toISOString().slice(0, 10)}T00:00:00.000Z`,
        now,
        discoveryStream,
      )
    : [];
  const scopedMissingDays = listMissingDays(
    startDay,
    durationDays,
    canonicalDays,
  );
  const nextNeededClosedDay = scopedMissingDays.find((day) =>
    isClosedUtcDay(day, now),
  );
  const artifacts = scope
    ? await tx<ReportingArtifactRow[]>`
        SELECT id::text, content, content_sha256, collected_at
        FROM raw_artifacts
        WHERE application_id = ${applicationId}
          AND company_id = ${companyId}
          AND provider = 'google-play-cloud-storage'
          AND stream = ${`store.discovery.${scope.connection_id}`}
        ORDER BY collected_at DESC, id DESC
        LIMIT 1
      `
    : [];
  const rawDays = new Map<string, string>();
  let hasUnknownSummary = false;
  for (const artifact of artifacts) {
    const summary = verifiedDerivedDays(artifact, now);
    if (!summary || summary.length === 0) {
      hasUnknownSummary = true;
      continue;
    }
    for (const day of summary) {
      if (!rawDays.has(day)) rawDays.set(day, artifact.id);
    }
  }
  const latestReportingDay = [...rawDays.keys()].sort().at(-1) ?? null;
  const latestReportingArtifactId = latestReportingDay
    ? (rawDays.get(latestReportingDay) ?? null)
    : null;
  const latestCanonical = canonicalDays.at(-1) ?? null;
  const nextNeededHasRaw = nextNeededClosedDay
    ? rawDays.has(nextNeededClosedDay)
    : false;
  let sourceState: StoreConversionReportingCoverage["sourceState"] = "unknown";
  if (nextNeededHasRaw) {
    sourceState = "processing_mismatch";
  } else if (
    nextNeededClosedDay &&
    artifacts.length > 0 &&
    !hasUnknownSummary
  ) {
    sourceState = "source_unavailable";
  } else if (!nextNeededClosedDay && (latestReportingDay || latestCanonical)) {
    sourceState = "covered";
  }
  if (hasUnknownSummary && sourceState === "source_unavailable")
    sourceState = "unknown";

  return {
    asOf: now.toISOString(),
    sourceState: validCursor ? sourceState : "unknown",
    discoveryCursorId: cursorId,
    lastAttemptAt: validScope?.last_attempt_at?.toISOString() ?? null,
    lastAttemptStatus: validScope?.last_attempt_status ?? null,
    lastAttemptErrorCode: validScope?.last_attempt_error_code ?? null,
    lastSuccessAt: validScope?.last_success_at?.toISOString() ?? null,
    latestReportingDay,
    latestReportingArtifactId,
    latestCanonicalDay: latestCanonical?.day ?? null,
    latestCanonicalArtifactId: latestCanonical?.rawArtifactId ?? null,
    latestCanonicalObservationIds: latestCanonical
      ? [
          latestCanonical.visitorsObservationId,
          latestCanonical.acquisitionsObservationId,
          ...(latestCanonical.ratioObservationId
            ? [latestCanonical.ratioObservationId]
            : []),
        ]
      : [],
    nextNeededClosedDay: nextNeededClosedDay ?? null,
  };
}

function stableReportingCoverageTimestamp(
  previous: StoreConversionReportingCoverage | undefined,
  current: StoreConversionReportingCoverage,
): StoreConversionReportingCoverage {
  if (!previous) return current;
  return previous.asOf.slice(0, 10) === current.asOf.slice(0, 10) &&
    canonicalSha256({ ...previous, asOf: current.asOf }) ===
      canonicalSha256(current)
    ? { ...current, asOf: previous.asOf }
    : current;
}

function verifiedDerivedDays(
  artifact: ReportingArtifactRow,
  now: Date,
): string[] | null {
  if (!artifact.content) return null;
  const digest = createHash("sha256")
    .update(artifact.content, "utf8")
    .digest("hex");
  if (digest !== artifact.content_sha256) return null;
  let value: unknown;
  try {
    value = JSON.parse(artifact.content);
  } catch {
    return null;
  }
  if (!isJsonRecord(value) || !isJsonRecord(value.normalization)) return null;
  const normalization = value.normalization;
  if (
    normalization.revision !== "google-play-cloud-storage-v4" ||
    !Array.isArray(normalization.derivedDays) ||
    normalization.derivedDays.length === 0 ||
    new Set(normalization.derivedDays).size !==
      normalization.derivedDays.length ||
    !normalization.derivedDays.every(isUtcDay)
  )
    return null;
  const closedBy = Math.min(artifact.collected_at.getTime(), now.getTime());
  return normalization.derivedDays.filter(
    (day) => Date.parse(`${day}T00:00:00.000Z`) + DAY_MS <= closedBy,
  );
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUtcDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function isClosedUtcDay(day: string, now: Date): boolean {
  return Date.parse(`${day}T00:00:00.000Z`) + DAY_MS <= now.getTime();
}

function waitingReadout(
  planSha256: string,
  bindRequestId: string,
  status: "waiting_publication" | "blocked",
  blocker: string | null,
): StoreConversionReadout {
  return StoreConversionReadoutSchema.parse({
    revision: 1,
    status,
    planSha256,
    bindRequestId,
    publication: null,
    window: null,
    days: [],
    coveredDays: 0,
    missingDays: [],
    aggregate: null,
    collectionFreshness: "unknown",
    blocker,
    outcome: null,
    completedAt: null,
    learning: null,
  });
}

function makeWindow(
  publishedAt: string,
  durationDays: number,
  reportingGraceDays: 7,
) {
  const published = new Date(publishedAt);
  const start = Date.UTC(
    published.getUTCFullYear(),
    published.getUTCMonth(),
    published.getUTCDate() + 1,
  );
  const end = start + durationDays * DAY_MS;
  const reportingDeadlineAt = end + reportingGraceDays * DAY_MS;
  return {
    startDay: new Date(start).toISOString(),
    lastDay: new Date(end - DAY_MS).toISOString().slice(0, 10),
    endExclusive: new Date(end).toISOString(),
    reportingDeadlineAt: new Date(reportingDeadlineAt).toISOString(),
    reportingDeadlineDay: new Date(reportingDeadlineAt)
      .toISOString()
      .slice(0, 10),
  };
}

function listMissingDays(
  startDay: string,
  durationDays: number,
  days: readonly { day: string }[],
): string[] {
  const present = new Set(days.map((day) => day.day));
  const start = Date.parse(startDay);
  return Array.from({ length: durationDays }, (_, index) =>
    new Date(start + index * DAY_MS).toISOString().slice(0, 10),
  ).filter((day) => !present.has(day));
}

function aggregateDays(
  days: readonly { visitors: string; acquisitions: string }[],
): StoreConversionReadout["aggregate"] {
  if (days.length === 0) return null;
  const visitors = days.reduce((sum, day) => sum + BigInt(day.visitors), 0n);
  const acquisitions = days.reduce(
    (sum, day) => sum + BigInt(day.acquisitions),
    0n,
  );
  const ratio = visitors === 0n ? null : roundedRatio(acquisitions, visitors);
  return {
    visitors: visitors.toString(),
    acquisitions: acquisitions.toString(),
    ratio,
  };
}

function ratioMeetsTarget(
  aggregate: NonNullable<StoreConversionReadout["aggregate"]>,
  target: number,
): boolean {
  const targetScaled = BigInt(Math.round(target * Number(RATIO_SCALE)));
  return (
    BigInt(aggregate.acquisitions) * RATIO_SCALE >=
    BigInt(aggregate.visitors) * targetScaled
  );
}

function roundedRatio(acquisitions: bigint, visitors: bigint): string | null {
  if (visitors <= 0n || acquisitions < 0n || acquisitions > visitors)
    return null;
  const scaled = (acquisitions * RATIO_SCALE + visitors / 2n) / visitors;
  return `${String(scaled / RATIO_SCALE)}.${(scaled % RATIO_SCALE).toString().padStart(12, "0")}`;
}

function formatRatio(value: string): string | null {
  if (!/^(?:\d+)(?:\.\d+)?$/.test(value)) return null;
  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.length > 12 && /[^0]/.test(fraction.slice(12))) return null;
  const normalized = `${whole}.${fraction.slice(0, 12).padEnd(12, "0")}`;
  return /^(?:0\.\d{12}|1\.000000000000)$/.test(normalized) ? normalized : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function uuid(value: string, label: string): string {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new StoreConversionReadoutError(`Invalid ${label} id`);
  return value;
}
