import {
  EvidenceIdSchema,
  PlayListingObservationPlanSchema,
  type PlayListingObservationPlan,
  type PlayListingProspectiveDecision,
} from "@lantern/contracts";

export type IntentProspectiveCandidate = Omit<
  PlayListingProspectiveDecision,
  "status" | "listingProposalId" | "experimentId"
> & {
  status:
    | Exclude<PlayListingProspectiveDecision["status"], "draft_prepared">
    | "ready_to_prepare";
};

/** Exploratory operational guards, not a power calculation or causal estimator. */
export function planProspectiveListingIntent(input: {
  protocolId: string;
  protocol: PlayListingObservationPlan;
  history: readonly PlayListingObservationPlan[];
  verifiedClaims: readonly string[];
  currentShortDescription: string | null;
  preparedAt: string;
}): IntentProspectiveCandidate {
  const protocol = PlayListingObservationPlanSchema.parse(input.protocol);
  const protocolId = EvidenceIdSchema.parse(input.protocolId);
  if (input.history.length > 28)
    throw new Error("Intent baseline exceeds 28 reporting days");
  const artifacts = new Map(
    protocol.metrics.map((m) => [m.metric, m.artifactId]),
  );
  const seen = new Set<string>();
  const cutoff = new Date(
    Date.parse(`${protocol.reportingDay}T00:00:00Z`) - 27 * 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  const history = input.history.map((raw) => {
    const day = PlayListingObservationPlanSchema.parse(raw);
    if (
      day.applicationId !== protocol.applicationId ||
      day.companyId !== protocol.companyId ||
      day.packageName !== protocol.packageName ||
      day.reportingDay > protocol.reportingDay ||
      day.reportingDay < cutoff ||
      seen.has(day.reportingDay) ||
      day.metrics.some((m) => artifacts.get(m.metric) !== m.artifactId)
    ) {
      throw new Error(
        "Prospective intent baseline scope, source, or reporting-day mismatch",
      );
    }
    seen.add(day.reportingDay);
    return day;
  });
  const eligible = history.filter(
    (day) =>
      BigInt(
        day.metrics.find(
          (m) => m.metric === "store_listing_install_intent_visitors",
        )?.value ?? "0",
      ) > 0n,
  );
  const visitorDays = eligible.reduce(
    (total, day) =>
      total +
      BigInt(
        day.metrics.find(
          (m) => m.metric === "store_listing_install_intent_visitors",
        )?.value ?? "0",
      ),
    0n,
  );
  const rates = eligible
    .map((day) =>
      Number(
        day.metrics.find(
          (m) => m.metric === "store_listing_install_click_through_rate",
        )?.value,
      ),
    )
    .sort((a, b) => a - b);
  const middle = Math.floor(rates.length / 2);
  const baseline =
    rates.length === 0
      ? null
      : rates.length % 2
        ? (rates[middle] ?? null)
        : ((rates[middle - 1] ?? 0) + (rates[middle] ?? 0)) / 2;
  const target =
    baseline === null || baseline === 1
      ? null
      : Math.min(1, baseline === 0 ? 0.01 : baseline * 1.1);
  const claims = input.verifiedClaims.filter(
    (value) => value.trim().length > 0,
  );
  let variant: string | null = null;
  for (let offset = 1; offset < claims.length; offset++) {
    const text = [...claims.slice(offset), ...claims.slice(0, offset)].join(
      ". ",
    );
    if (text.length <= 80 && text !== input.currentShortDescription) {
      variant = text;
      break;
    }
  }
  let status: IntentProspectiveCandidate["status"] = "ready_to_prepare";
  let nextStep =
    "Review the saved listing variant and draft experiment. Refresh its exact listing base and bind a compatible intent measurement plan before separate approval or launch.";
  if (eligible.length < 7 || visitorDays < 100n) {
    status = "collect_baseline";
    nextStep = `Refresh all three unfiltered intent CSVs for the latest 28-day period. The current baseline has ${eligible.length.toString()} eligible complete reporting days and ${visitorDays.toString()} visitor-days; the exploratory guard requires at least 7 days and 100 visitor-days. Missing days remain unknown.`;
  } else if (target === null) {
    status = "needs_measurement_design";
    nextStep =
      "The daily rate is at its ceiling or unavailable. Choose a measurable goal before preparing another listing experiment.";
  } else if (!variant || input.currentShortDescription === null) {
    status = "needs_verified_variant";
    nextStep =
      "Confirm at least two concise verified positioning claims and refresh the default-locale listing. Preparation only rotates confirmed wording; it does not invent features or propose a no-op change.";
  }
  return {
    revision: "play-listing-prospective.v1",
    applicationId: protocol.applicationId,
    companyId: protocol.companyId,
    sourceProtocolId: protocolId,
    preparedAt: input.preparedAt,
    status,
    baselineDays: eligible.length,
    visitorDays: visitorDays.toString(),
    baseline,
    target,
    minimumBaselineDays: 7,
    minimumVisitorDays: "100",
    durationDays: 28,
    aggregation: "median_daily_ratio",
    hypothesis:
      "Leading with a different ordering of verified product benefits will raise the median daily listing install click-through rate by the predeclared exploratory goal over a separate prospective 28-day window.",
    rationale:
      "Use the retained intent baseline to test positioning while preserving the existing acquisition experiment. The 10% relative goal (1 percentage point for a zero baseline), 100 visitor-day guard and 28-day timebox are conservative MVP planning heuristics, not a sample-size or power calculation. At least seven baseline days reduce reliance on one day.",
    nextStep,
    assumptions: [
      "Operator-attested unfiltered application CSVs; provider does not certify their application or filter identity.",
      "Visitor-days may include the same person on different days; they are not period-unique users.",
      "Compare the median of valid daily ratios, not a synthetic period-unique click-through rate.",
      "Observational pre/post comparison cannot attribute causal acquisition lift; no confidence or significance estimate is claimed.",
    ],
    failureConditions: [
      "Missing post-window reporting days, fewer than 100 visitor-days, or concurrent listing/releases/marketing make the result inconclusive.",
      "Failure to reach the frozen target after a complete qualified 28-day window falsifies the exploratory prediction; it does not prove a causal effect.",
    ],
    sourceObservationIds: [
      ...new Set(
        (history.length ? history : [protocol]).flatMap((day) =>
          day.metrics.map((m) => m.observationId),
        ),
      ),
    ],
    targetShortDescription: variant,
    approvalRequired: true,
    automaticLaunch: false,
  };
}
