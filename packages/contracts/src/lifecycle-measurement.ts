import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";
import { IntegrationProviderSchema } from "./integrations.js";
import { LifecycleJourneyKeySchema } from "./lifecycle-engagement.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * Provider-neutral lifecycle holdout measurement. Lantern ingests normalized
 * aggregate results from the configured experiment or analytics provider and
 * applies only its own deterministic admissibility and decision policy; it
 * never computes significance and never stores or accepts recipient-level
 * identities, addresses, or device tokens.
 */
export const lifecycleMeasurementCapability = "lifecycle.measurement.result";
export const lifecycleMeasurementScope = "lifecycle.measurement.write";
/** Evidence source owned by the measurement evaluator; reserved against generic writes. */
export const LIFECYCLE_MEASUREMENT_EVIDENCE_SOURCE =
  "lifecycle:measurement_result";
export const LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION = "1.3.0";
export const LIFECYCLE_MEASUREMENT_SNAPSHOT_SCHEMA_VERSION = "1.4.0";
export const LIFECYCLE_MEASUREMENT_EVIDENCE_SCHEMA_VERSION = "1.4.0";
export const LIFECYCLE_MEASUREMENT_EVALUATOR_VERSION = "1.4.0";

/**
 * Revision of the adapter that normalizes one provider's experiment or
 * analytics export into an aggregate snapshot. Every pinned adapter revision in
 * this repository is provider-scoped — `dittofeed@2026.09.11`,
 * `mastodon@1.0.0` — and a connection's `manifestRevision` names the adapter
 * its data was read with, so the measurement revision is derived from the
 * provider it normalizes rather than named once for all providers. A result
 * therefore cannot be attested by a connection pinned to another provider's
 * adapter revision, and every provider has exactly one revision whose results
 * may be graded.
 *
 * What this does not do, stated rather than implied: no provider export reader
 * exists in this repository, so nothing here parses the payload a result cites.
 * What the domain enforces instead is that the readout is not free-floating:
 * the aggregate declares the digest of the normalized readout it is
 * (`resultSha256`), and a provider observation from the plan connection's
 * provider has to attest that digest, made after the conversion window it
 * reports on closed. A caller can therefore no longer cite a genuine
 * observation and submit numbers that observation never contained — the
 * numbers themselves have to be the content of a provider-authored record. The
 * remaining gap is stated rather than implied: nothing reconciles that record
 * against the export Lantern's own adapter would have normalized, so an
 * independent reconciliation still requires the reader that does not exist yet.
 */
export const LIFECYCLE_MEASUREMENT_ADAPTER_REVISION = "2026.09.12";

/** The one adapter revision whose normalized result a provider may be graded on. */
export function lifecycleMeasurementAdapterRevision(provider: string): string {
  return `${provider}@${LIFECYCLE_MEASUREMENT_ADAPTER_REVISION}`;
}
export const LIFECYCLE_MEASUREMENT_MAX_WINDOW_HOURS = 24 * 365;
export const LIFECYCLE_MEASUREMENT_MAX_DATA_LATENCY_HOURS = 24 * 90;
/**
 * Analyses one plan revision may precommit. Every look is another chance for
 * noise to clear the plan's criterion, so the count is bounded, declared before
 * the experiment runs, and corrected for in the confidence each look must
 * report.
 */
export const LIFECYCLE_MEASUREMENT_MAX_PLANNED_LOOKS = 12;

/** Allowance for provider clock drift when validating an observed timestamp against the server clock. */
export const LIFECYCLE_MEASUREMENT_CLOCK_SKEW_MS = 5 * 60 * 1_000;

/**
 * Metric, guardrail, or method identity. The shape rejects the lexical forms
 * recipient data arrives in — `@` and whitespace are excluded outright, every
 * dot/colon/underscore/hyphen-separated segment must carry a letter so a bare
 * account number, phone number, or `user:123` cannot pose as an identifier,
 * and a run of seven or more digits is refused as a dialable or account-length
 * number. Metric identities are additionally resolved against the journey
 * revision's declared measurement, so the value is a catalogued key rather
 * than free text.
 */

/** Mixed hex-and-digit run long enough to be an opaque device or account token. */
const LifecycleMeasurementHexTokenPattern = /^(?=.*\d)[0-9a-f]{12,}$/i;

/**
 * A key that names a recipient rather than a catalogued thing: a namespace that
 * identifies people — `user`, `account`, `customer`, `recipient`, … — followed
 * by the handle it identifies, written the way a handle is. `customer-alice`,
 * `account.alice`, `user:alice`, and `customer_alice` are durable recipient
 * data once a plan is stored, and the shape cannot tell `account-alice` from a
 * plausible metric called `account-activation`, so an ambiguous key is refused
 * rather than stored: name the key after the journey or metric it measures
 * instead.
 *
 * A key that merely contains one of these words is not a reference, and neither
 * is one that does not open with the namespace. The handle has to be one word:
 * a namespace followed by a single token — `customer_alice` — is a reference,
 * while the underscore-joined words a metric is named with — the
 * `customer_voice_followup` a catalogue declares — are not. Metric and
 * guardrail keys are additionally resolved against the journey revision's
 * declared measurement — the catalogue, not this pattern, is what makes
 * `profile_completion_rate` a legitimate key and `profile_alice` not — so the
 * pattern is the fail-closed edge for the keys no catalogue resolves: plan
 * keys, journey keys, and the provider identity a snapshot claims.
 */
const LifecycleMeasurementSubjectReferencePattern =
  /^(?:user|usr|uid|acct|account|device|subscriber|profile|recipient|customer|contact|member|buyer|shopper|lead|patient|employee|student|guest|attendee|person|individual|identity|handle|visitor|player)[-._:][0-9a-z]+$/i;

export const LifecycleMeasurementIdentifierSchema = z
  .string()
  .trim()
  .min(2)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
  .refine(
    (value) =>
      !/\d{7}/.test(value) &&
      !LifecycleMeasurementSubjectReferencePattern.test(value) &&
      value
        .split(/[._:-]/)
        .every(
          (segment) =>
            segment.length > 0 &&
            /[a-z]/i.test(segment) &&
            !LifecycleMeasurementHexTokenPattern.test(segment),
        ),
    {
      message:
        "identifier segments must contain a letter, must not carry a long digit run, must not be an opaque token, and must not name a recipient",
    },
  );

/**
 * Digit groupings no provider version uses but a recipient reference does: a
 * telephone number (`555.123.4567`) and a social-security number are the same
 * shape as a dotted version, so the grouping itself is what has to be refused.
 * A leading `v` is part of the version shape and does not exempt the grouping.
 */
const LifecycleMeasurementIdentifierNumberPattern =
  /^v?(?:\d{3}[.-]\d{2}[.-]\d{4}|\d{3}[.-]\d{3}[.-]\d{4})$/;

/**
 * A build stamp a provider appends to a version: a calendar date and an
 * optional counter. The date is what distinguishes the digits from an account
 * or telephone number — `2026091201` is `2026-09-12` plus counter `01`, while
 * `5551234567` carries no such structure and stays refused. The shape only
 * bounds the fields; whether the day exists is settled by the calendar, so
 * `2026023101` is refused where the pattern alone would admit it.
 */
const LifecycleMeasurementBuildStampPattern =
  /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{0,2}$/;

/** Whether a year, month, and day name a real calendar date. */
function isCalendarDate(
  year: number | undefined,
  month: number | undefined,
  day: number | undefined,
): boolean {
  if (year === undefined || month === undefined || day === undefined) {
    return false;
  }
  if (year < 1900 || year > 2099) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Whether a run of digits is a build stamp rather than an echoed reference.
 * Shared by the whole-value check and the suffix check so a short stamp such as
 * `20260912` is judged the same way in both: a version suffix carries a stamp
 * whether the provider wrote eight digits or ten, and the date is what makes it
 * a stamp rather than a telephone number.
 */
function isBuildStamp(run: string): boolean {
  if (!LifecycleMeasurementBuildStampPattern.test(run)) return false;
  return isCalendarDate(
    Number(run.slice(0, 4)),
    Number(run.slice(4, 6)),
    Number(run.slice(6, 8)),
  );
}

/** Digits a version carries before any build or pre-release suffix. */
function versionCoreDigits(value: string): number {
  const [core = value] = value.split(/[+-]/, 1);
  return core.replace(/\D/g, "").length;
}

/**
 * Whether a version core as long as a reference number is built from a date:
 * `2026.09.12.10` is a dated release with a build counter, while
 * `1234.567.8901` carries the same number of digits with no such structure.
 * The core's segments are the dot-separated groups a version is written with.
 */
function isDateShapedVersionCore(value: string): boolean {
  const [core = value] = value.split(/[+-]/, 1);
  const segments = core.replace(/^v/, "").split(".");
  if (segments.length < 3) return false;
  return isCalendarDate(
    Number(segments[0]),
    Number(segments[1]),
    Number(segments[2]),
  );
}

/** The build or pre-release suffix a version carries, if any. */
function versionSuffix(value: string): string | null {
  const match = /[-+]([0-9A-Za-z][0-9A-Za-z.-]*)$/.exec(value);
  return match?.[1] ?? null;
}

/**
 * Whether a version suffix is a recipient reference rather than a build
 * identifier. A suffix is the part of a version a provider composes from
 * whatever it has to hand — a build counter, a commit, a group id — so it is
 * graded component by component the way an identifier is: a grouped telephone
 * or account number (`555.123.4567`), a handle that opens with a subject
 * namespace (`customer-alice`), an opaque mixed hex token
 * (`9f2b7c1d4e5a6b7`), or a bare digit run too long to be a counter is a
 * reference someone can be identified by once the version is persisted, and
 * the shape of a version does not make it safe.
 */
function isReferenceVersionSuffix(suffix: string): boolean {
  if (LifecycleMeasurementIdentifierNumberPattern.test(suffix)) return true;
  if (LifecycleMeasurementSubjectReferencePattern.test(suffix)) return true;
  return suffix.split(/[.-]/).some((component) => {
    if (component.length === 0) return true;
    if (LifecycleMeasurementHexTokenPattern.test(component)) return true;
    // A run this long is a number the provider echoed, not a counter — unless
    // it is a build stamp, which a version suffix may carry at any length.
    return /^\d{7,9}$/.test(component) && !isBuildStamp(component);
  });
}

/**
 * Provider calculation version. Version-shaped rather than free text: an
 * optional `v`, a sequence of dotted number segments each bounded to a length
 * no account or device number reaches, and an optional build or pre-release
 * suffix. Bounded segments reject the long numbers a provider might echo as a
 * customer or device reference, and a dotted `3-3-4`, `3-2-4`, or `4-3-4`
 * number is refused outright, so a telephone or account number cannot be
 * stored here merely because a version and a dotted number share a shape. A
 * core carrying ten or more digits is admitted only when it is dated — a
 * version is written with a few short groups, and `1234.567.8901` is what that
 * many digits look like without a date to explain them. A suffix may carry a
 * ten-digit build stamp, but only a real one: `1.2.3+2026091201` is a version,
 * while `1.2.3+2026023101` and `1.2.3+5551234567` are not; and a suffix that
 * is a reference rather than a build identifier — `1.2.3+555.123.4567`,
 * `1.2.3+customer-alice`, `1.2.3-9f2b7c1d4e5a6b7` — is refused whatever its
 * digits say. The durable fix is to resolve the version against an
 * adapter-owned catalogue and keep the raw provider string out of the domain,
 * which no catalogue in this repository provides yet.
 */
export const LifecycleMeasurementVersionSchema = z
  .string()
  .trim()
  .regex(
    /^v?[0-9]{1,6}(?:\.[0-9]{1,6}){1,3}(?:[-+][0-9A-Za-z][0-9A-Za-z.-]{0,15})?$/,
  )
  .refine(
    (value) => {
      if (LifecycleMeasurementIdentifierNumberPattern.test(value)) return false;
      if (versionCoreDigits(value) >= 10 && !isDateShapedVersionCore(value)) {
        return false;
      }
      const suffix = versionSuffix(value);
      if (suffix !== null && isReferenceVersionSuffix(suffix)) return false;
      return [...value.matchAll(/\d{10,}/g)].every(([run]) =>
        isBuildStamp(run),
      );
    },
    {
      message:
        "a calculation version must not be shaped like a telephone, account, or subject number",
    },
  );

/**
 * Significance method, restricted to the vocabulary this domain reasons about.
 * A provider's own method names are mapped into it by the adapter, because
 * promoting a provider string into the domain would make an arbitrary caller
 * string — including a handle shaped like `user:alice` — part of a persisted
 * contract that no catalogue can check.
 */
export const LifecycleMeasurementSignificanceMethodSchema = z.enum([
  "two_proportion_z_test",
  "welch_t_test",
  "mann_whitney_u_test",
  "sequential_z_test",
]);
export type LifecycleMeasurementSignificanceMethod = z.infer<
  typeof LifecycleMeasurementSignificanceMethodSchema
>;

/** Catalogued keys: journey, plan, and metric identities are names, never tokens. */
export const LifecycleMeasurementKeySchema = LifecycleJourneyKeySchema.refine(
  (value) =>
    /[a-z]/i.test(value) &&
    !LifecycleMeasurementHexTokenPattern.test(value) &&
    !LifecycleMeasurementSubjectReferencePattern.test(value),
  {
    message:
      "key must contain a letter, must not be an opaque token, and must not name a recipient",
  },
);

/**
 * Provider identity a snapshot claims. The shared integration shape bounds the
 * characters but accepts any lowercase name, so the same hygiene a key gets is
 * applied here: a provider named `customer-alice` would be persisted with the
 * snapshot, its calculated adapter revision, and its whole evidence trail, and
 * nothing else in this domain would notice. The evaluator additionally
 * requires the plan's connection to name this provider, so the value is graded
 * against state the caller cannot choose.
 */
export const LifecycleMeasurementProviderSchema =
  IntegrationProviderSchema.refine(
    (value) =>
      !LifecycleMeasurementSubjectReferencePattern.test(value) &&
      !/\d{7}/.test(value) &&
      !LifecycleMeasurementHexTokenPattern.test(value),
    {
      message:
        "provider must be a provider name, not a recipient reference or an opaque token",
    },
  );

export const LifecycleMeasurementAssignedUnitSchema = z.enum([
  "account",
  "device",
  "session",
  "household",
]);
export type LifecycleMeasurementAssignedUnit = z.infer<
  typeof LifecycleMeasurementAssignedUnitSchema
>;

export const LifecycleMeasurementAssignmentMethodSchema = z.enum([
  "randomized_unit",
  "deterministic_hash",
  "time_split",
]);
export type LifecycleMeasurementAssignmentMethod = z.infer<
  typeof LifecycleMeasurementAssignmentMethodSchema
>;

/** Which way a metric must move to count as an improvement. */
export const LifecycleMeasurementDirectionSchema = z.enum([
  "increase",
  "decrease",
]);
export type LifecycleMeasurementDirection = z.infer<
  typeof LifecycleMeasurementDirectionSchema
>;

export const LifecycleMeasurementPrimaryMetricSchema = z
  .object({
    metricKey: LifecycleMeasurementIdentifierSchema,
    direction: LifecycleMeasurementDirectionSchema,
  })
  .strict();
export type LifecycleMeasurementPrimaryMetric = z.infer<
  typeof LifecycleMeasurementPrimaryMetricSchema
>;

export const LifecycleMeasurementGuardrailSchema = z
  .object({
    metricKey: LifecycleMeasurementIdentifierSchema,
    direction: LifecycleMeasurementDirectionSchema,
    maxDegradationPercent: z.number().gt(0).max(100),
  })
  .strict();
export type LifecycleMeasurementGuardrail = z.infer<
  typeof LifecycleMeasurementGuardrailSchema
>;

/** Treatment and holdout must account for the whole eligible population. */
export const LifecycleMeasurementAllocationSchema = z
  .object({
    treatmentPercent: z.number().gt(0).lt(100),
    holdoutPercent: z.number().gt(0).lt(100),
  })
  .strict()
  .refine(
    (value) =>
      Math.abs(value.treatmentPercent + value.holdoutPercent - 100) < 1e-9,
    {
      message: "treatmentPercent and holdoutPercent must total 100",
      path: ["holdoutPercent"],
    },
  );
export type LifecycleMeasurementAllocation = z.infer<
  typeof LifecycleMeasurementAllocationSchema
>;

/**
 * When the experiment may be read. A fixed horizon is one precommitted
 * analysis; a sequential plan precommits the cadence between analyses and how
 * many analyses it will spend, so the number of looks is declared before the
 * data is seen rather than discovered by looking again.
 *
 * The declared windows fix how long each analysis measures, which is why a
 * plan that its own windows cannot carry out — a horizon beyond the measured
 * span, or analyses spaced closer than one measured window — is refused when
 * the plan is recorded rather than left open forever.
 */
export const LifecycleMeasurementStopRuleSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("fixed_horizon"),
      horizonHours: z
        .number()
        .int()
        .positive()
        .max(LIFECYCLE_MEASUREMENT_MAX_WINDOW_HOURS),
    })
    .strict(),
  z
    .object({
      kind: z.literal("sequential"),
      analysisIntervalHours: z
        .number()
        .int()
        .positive()
        .max(LIFECYCLE_MEASUREMENT_MAX_WINDOW_HOURS),
      plannedLooks: z
        .number()
        .int()
        .min(1)
        .max(LIFECYCLE_MEASUREMENT_MAX_PLANNED_LOOKS),
    })
    .strict(),
]);
export type LifecycleMeasurementStopRule = z.infer<
  typeof LifecycleMeasurementStopRuleSchema
>;

/**
 * Versioned measurement plan. A plan revision is immutable; re-planning
 * creates a new revision that supersedes the previous one without rewriting
 * it. Every field that can select the population, define the metric, decide
 * significance, or end the experiment is explicit so the plan digest is
 * falsifiable.
 */
export const LifecycleMeasurementPlanDraftSchema = z
  .object({
    planKey: LifecycleMeasurementKeySchema,
    revision: z.number().int().positive().max(1_000_000),
    connectionId: IntegrationConnectionIdSchema,
    journeyKey: LifecycleMeasurementKeySchema,
    journeyRevision: z.number().int().positive().max(1_000_000),
    eligiblePopulationSha256: Sha256Schema,
    assignedUnit: LifecycleMeasurementAssignedUnitSchema,
    allocation: LifecycleMeasurementAllocationSchema,
    assignmentMethod: LifecycleMeasurementAssignmentMethodSchema,
    /**
     * When the plan's timeline opens. Every readout measures a period fixed by
     * this instant before the data is seen: the look at ordinal `n` measures
     * the period that opens `n - 1` analysis intervals later. A precommitted
     * look count without a precommitted timeline would leave the caller free to
     * choose which periods to look at after seeing earlier ones, which is the
     * adaptive selection the count exists to rule out.
     */
    firstExposureWindowStart: IsoDateTimeSchema,
    exposureWindowHours: z
      .number()
      .int()
      .positive()
      .max(LIFECYCLE_MEASUREMENT_MAX_WINDOW_HOURS),
    conversionWindowHours: z
      .number()
      .int()
      .positive()
      .max(LIFECYCLE_MEASUREMENT_MAX_WINDOW_HOURS),
    primaryMetric: LifecycleMeasurementPrimaryMetricSchema,
    guardrails: z
      .array(LifecycleMeasurementGuardrailSchema)
      .max(20)
      .refine(
        (guardrails) =>
          new Set(guardrails.map((guardrail) => guardrail.metricKey)).size ===
          guardrails.length,
        { message: "guardrail metric keys must be unique" },
      ),
    minimumSamplePerArm: z.number().int().positive().max(1_000_000_000),
    minimumExposureCoveragePercent: z.number().gt(0).max(100),
    sampleRatioTolerancePercent: z.number().gt(0).max(100),
    dataLatencyAllowanceHours: z
      .number()
      .int()
      .positive()
      .max(LIFECYCLE_MEASUREMENT_MAX_DATA_LATENCY_HOURS),
    /**
     * Confidence the plan commits to before the experiment runs. The provider
     * reports the confidence it calculated at; the plan is what decides whether
     * that result answers the question the plan asked, so a provider cannot
     * weaken the criterion after the fact by returning a lower confidence level
     * or a larger p-value. A plan that precommits several analyses has to hold
     * each of them to a stricter level than the whole, because several chances
     * to clear one level are not the same claim as one chance at it.
     */
    minimumConfidenceLevel: z.number().gt(0).lt(1),
    stopRule: LifecycleMeasurementStopRuleSchema,
  })
  .strict()
  .superRefine((plan, context) => {
    // The windows fix how long each analysis measures, so whether the plan can
    // carry out its own stop rule is a property of the plan alone. A plan its
    // windows cannot carry out would never settle: an unreachable horizon or an
    // off-cadence readout can only ever report that the stop rule was not
    // reached, and the experiment would stay open with no analysis that could
    // close it.
    const measuredHours = plan.exposureWindowHours + plan.conversionWindowHours;
    if (plan.stopRule.kind === "fixed_horizon") {
      // A fixed horizon is read once, when it elapses, and a readout only
      // measures what the declared windows cover. A horizon shorter than the
      // measured span would read before the conversion window closed; a longer
      // one would stop at an instant the plan's windows never measure.
      if (plan.stopRule.horizonHours !== measuredHours) {
        context.addIssue({
          code: "custom",
          path: ["stopRule", "horizonHours"],
          message: `A fixed horizon is the ${String(measuredHours)} hours the declared windows measure, not ${String(plan.stopRule.horizonHours)}`,
        });
      }
      return;
    }
    const { analysisIntervalHours, plannedLooks } = plan.stopRule;
    if (measuredHours % analysisIntervalHours !== 0) {
      context.addIssue({
        code: "custom",
        path: ["stopRule", "analysisIntervalHours"],
        message: `The declared windows measure ${String(measuredHours)} hours, which is not a whole number of ${String(analysisIntervalHours)}-hour analysis intervals`,
      });
    } else if (plannedLooks > 1 && analysisIntervalHours < measuredHours) {
      context.addIssue({
        code: "custom",
        path: ["stopRule", "analysisIntervalHours"],
        message: `Analyses spaced ${String(analysisIntervalHours)} hours apart would re-measure a period an earlier analysis already measured`,
      });
    }
  });
export type LifecycleMeasurementPlanDraft = z.infer<
  typeof LifecycleMeasurementPlanDraftSchema
>;

export const LifecycleMeasurementArmSchema = z
  .object({
    assigned: z.number().int().nonnegative(),
    exposed: z.number().int().nonnegative(),
    conversions: z.number().int().nonnegative(),
    /**
     * Provider-computed metric for the arm. A rate or a count, never a raw
     * value and never a signed delta: an arm cannot carry a negative rate or a
     * negative number of conversions. The metric is the provider's, over the
     * denominator the provider's own metric definition names, so Lantern does
     * not derive it from `conversions` and `exposed` and does not grade the two
     * against each other; only the direction and magnitude the provider reports
     * for its own metric are reconciled with each other.
     */
    metricValue: z.number().nonnegative(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.exposed > value.assigned) {
      context.addIssue({
        code: "custom",
        path: ["exposed"],
        message: "exposed must not exceed assigned",
      });
    }
    if (value.conversions > value.exposed) {
      context.addIssue({
        code: "custom",
        path: ["conversions"],
        message: "conversions must not exceed exposed",
      });
    }
  });
export type LifecycleMeasurementArm = z.infer<
  typeof LifecycleMeasurementArmSchema
>;

export const LifecycleMeasurementArmsSchema = z
  .object({
    treatment: LifecycleMeasurementArmSchema,
    holdout: LifecycleMeasurementArmSchema,
  })
  .strict();
export type LifecycleMeasurementArms = z.infer<
  typeof LifecycleMeasurementArmsSchema
>;

/**
 * Provider-computed statistics. Lantern does not reproduce or reinterpret the
 * provider's significance calculation; it records the method, the version, and
 * the decision inputs the provider produced.
 */
export const LifecycleMeasurementSignificanceSchema = z
  .object({
    method: LifecycleMeasurementSignificanceMethodSchema,
    confidenceLevel: z.number().gt(0).lt(1),
    significant: z.boolean(),
    pValue: z.number().gte(0).lte(1).nullable(),
  })
  .strict();
export type LifecycleMeasurementSignificance = z.infer<
  typeof LifecycleMeasurementSignificanceSchema
>;

export const LifecycleMeasurementEffectSchema = z
  .object({
    absoluteEffect: z.number(),
    /**
     * Change relative to the holdout baseline. Both arms are non-negative
     * metrics, so a baseline-corrected change cannot fall below `-100%`: a
     * reported value below it is not a ratio of the two reported arms.
     */
    relativeEffectPercent: z.number().gte(-100).nullable(),
    confidenceInterval: z
      .object({ lower: z.number(), upper: z.number() })
      .strict(),
  })
  .strict();
export type LifecycleMeasurementEffect = z.infer<
  typeof LifecycleMeasurementEffectSchema
>;

export const LifecycleMeasurementGuardrailResultSchema = z
  .object({
    metricKey: LifecycleMeasurementIdentifierSchema,
    /** Guardrail arm values, non-negative for the same reason as the arms. */
    treatmentValue: z.number().nonnegative(),
    holdoutValue: z.number().nonnegative(),
  })
  .strict();
export type LifecycleMeasurementGuardrailResult = z.infer<
  typeof LifecycleMeasurementGuardrailResultSchema
>;

export const LifecycleMeasurementProviderResultSchema = z
  .object({
    calculationId: Sha256Schema,
    calculationVersion: LifecycleMeasurementVersionSchema,
    computedAt: IsoDateTimeSchema,
    significance: LifecycleMeasurementSignificanceSchema,
    effect: LifecycleMeasurementEffectSchema,
    // One value per guardrail key: a duplicate would let a harmless copy
    // shadow a harmful one when the evaluator grades the plan's guardrails.
    guardrails: z
      .array(LifecycleMeasurementGuardrailResultSchema)
      .max(20)
      .refine(
        (guardrails) =>
          new Set(guardrails.map((guardrail) => guardrail.metricKey)).size ===
          guardrails.length,
        { message: "guardrail metric keys must be unique" },
      ),
    /**
     * The stopping rule the provider reports for its own calculation, recorded
     * as diagnostic metadata. It carries no decisional weight: the plan's
     * precommitted analyses decide when the experiment is over, so a flag a
     * caller supplies neither vetoes a significant result the plan's own
     * criterion admitted nor ends an experiment that still has a look to
     * spend.
     */
    stopRuleSatisfied: z.boolean(),
  })
  .strict();
export type LifecycleMeasurementProviderResult = z.infer<
  typeof LifecycleMeasurementProviderResultSchema
>;

export const LifecycleMeasurementSnapshotStatusSchema = z.enum([
  "complete",
  "incomplete",
  "no_data",
]);
export type LifecycleMeasurementSnapshotStatus = z.infer<
  typeof LifecycleMeasurementSnapshotStatusSchema
>;

/**
 * Shape of a pinned adapter revision: `<provider>@<year>.<month>.<day>`. The
 * shape keeps anything but a revision out of the field; which revision is
 * admissible is decided against the snapshot's own provider below.
 */
export const LifecycleMeasurementAdapterRevisionSchema = z
  .string()
  .trim()
  .max(200)
  .regex(
    /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*@[0-9]{4}\.[0-9]{2}\.[0-9]{2}$/,
    "an adapter revision is <provider>@<year>.<month>.<day>",
  );

/**
 * Aggregate provider snapshot. `no_data` and `incomplete` are distinct from a
 * discovered zero: a result the provider never produced cannot be admitted as
 * a successful empty measurement.
 */
export const LifecycleMeasurementSnapshotSchema = z
  .object({
    provider: LifecycleMeasurementProviderSchema,
    /**
     * The pinned adapter revision that normalized the provider export into this
     * aggregate. The field carries a revision, not free text, and the snapshot
     * is refused unless it is exactly the revision pinned for its own provider,
     * so an invented or stale normalizer cannot be named here. The evaluator
     * additionally requires the plan's connection to be configured with this
     * revision, so a result is graded only when the connection and the result
     * agree on which adapter read the export.
     */
    adapterRevision: LifecycleMeasurementAdapterRevisionSchema,
    providerSnapshotId: Sha256Schema,
    /**
     * Digest of the provider payload this result was calculated from. It is
     * graded, not trusted: a cited source record must attest it as a provider
     * observation made by the provider that owns the plan's connection, so a
     * result cannot cite unrelated records or records Lantern authored.
     *
     * Known limitations, stated rather than implied: the digest binds a result
     * to a payload those records attest, not to the population, unit, or
     * account the payload covers. Lantern does not parse provider export
     * schemas, so a provider payload for another population cannot be told
     * apart from the one the plan names; what is enforced is that the plan's
     * population digest is the journey revision's own recorded audience
     * selection, that some provider observation from the connection's provider
     * vouches for the payload the result names, and that a catalogued adapter
     * revision the connection is pinned to produced the normalized result.
     */
    sourceSha256: Sha256Schema,
    /**
     * Canonical digest of the normalized readout this aggregate claims: the
     * numbers, bounds, and provider metadata below, digested without the
     * citations that vouch for them. It is graded, not trusted — it has to be
     * the digest of the readout the snapshot itself carries, and a cited
     * provider-authored `LifecycleMeasurementReadoutAttestation` record has to
     * bind this digest to the connection's provider, connection, adapter
     * revision, and export digest whose own digest that provider attests.
     * Without this a caller could cite a genuine provider observation and
     * submit numbers that observation never contained, which the payload digest
     * alone cannot detect: a payload digest says which export was read, not
     * what was normalized out of it.
     * `lifecycleMeasurementReadoutSha256` computes it.
     */
    resultSha256: Sha256Schema,
    observedAt: IsoDateTimeSchema,
    status: LifecycleMeasurementSnapshotStatusSchema,
    planKey: LifecycleMeasurementKeySchema,
    planRevision: z.number().int().positive().max(1_000_000),
    journeyKey: LifecycleMeasurementKeySchema,
    journeyRevision: z.number().int().positive().max(1_000_000),
    assignmentMethod: LifecycleMeasurementAssignmentMethodSchema,
    exposureWindowStart: IsoDateTimeSchema,
    exposureWindowEnd: IsoDateTimeSchema,
    conversionWindowEnd: IsoDateTimeSchema,
    primaryMetricKey: LifecycleMeasurementIdentifierSchema,
    /**
     * The eligible-population digest and unit the provider randomized over.
     * The digest has to be the audience selection the plan journey revision
     * was recorded under, not a digest the caller names.
     */
    eligiblePopulationSha256: Sha256Schema,
    assignedUnit: LifecycleMeasurementAssignedUnitSchema,
    arms: LifecycleMeasurementArmsSchema,
    result: LifecycleMeasurementProviderResultSchema.nullable(),
    sourceEvidenceIds: z.array(z.uuid()).min(1).max(50),
  })
  .strict()
  .superRefine((value, context) => {
    // The revision names the adapter that read this provider's export, so it
    // has to be the revision pinned for the provider the snapshot claims. A
    // result normalized under any other revision is not a catalogued reading of
    // that provider, whatever the connection it is submitted through is pinned
    // to.
    const pinnedRevision = lifecycleMeasurementAdapterRevision(value.provider);
    if (value.adapterRevision !== pinnedRevision) {
      context.addIssue({
        code: "custom",
        path: ["adapterRevision"],
        message: `A ${value.provider} result is normalized by ${pinnedRevision}, not ${value.adapterRevision}`,
      });
    }
    const start = Date.parse(value.exposureWindowStart);
    const exposureEnd = Date.parse(value.exposureWindowEnd);
    const conversionEnd = Date.parse(value.conversionWindowEnd);
    if (Number.isFinite(start) && Number.isFinite(exposureEnd)) {
      if (exposureEnd <= start) {
        context.addIssue({
          code: "custom",
          path: ["exposureWindowEnd"],
          message: "exposureWindowEnd must be after exposureWindowStart",
        });
      }
    }
    if (Number.isFinite(exposureEnd) && Number.isFinite(conversionEnd)) {
      if (conversionEnd < exposureEnd) {
        context.addIssue({
          code: "custom",
          path: ["conversionWindowEnd"],
          message: "conversionWindowEnd must not precede exposureWindowEnd",
        });
      }
    }
    if (value.status === "no_data") {
      if (value.result !== null) {
        context.addIssue({
          code: "custom",
          path: ["result"],
          message: "no_data snapshots must not carry a provider result",
        });
      }
      for (const [arm, counts] of Object.entries(value.arms)) {
        if (
          counts.assigned !== 0 ||
          counts.exposed !== 0 ||
          counts.conversions !== 0
        ) {
          context.addIssue({
            code: "custom",
            path: ["arms", arm],
            message: "no_data snapshots must not carry arm counts",
          });
        }
      }
    } else if (value.result === null) {
      context.addIssue({
        code: "custom",
        path: ["result"],
        message: "A measured snapshot requires the provider result",
      });
    }
  });
export type LifecycleMeasurementSnapshot = z.infer<
  typeof LifecycleMeasurementSnapshotSchema
>;

/** Content kind of a structured normalized-readout attestation record. */
export const LIFECYCLE_MEASUREMENT_READOUT_ATTESTATION_KIND =
  "lifecycle.measurement.readout_attestation";

/**
 * What a provider observation attests about one normalized readout: not that
 * some export existed, but which provider, connection, adapter revision, export
 * digest, and normalized-readout digest were observed together. The evaluator
 * requires one cited record carrying exactly this content, authored by a
 * service or an agent rather than an operator, and the provider has to attest
 * that record's own digest — so the aggregate's numbers rest on a record the
 * provider vouched for rather than on the caller's declaration about its own
 * result. It binds the connection and adapter revision as values rather than
 * relying on the surrounding snapshot fields agreeing by luck.
 *
 * The residual is stated rather than implied: this content is written through
 * the generic evidence path, because the pinned adapter reader that would
 * produce it does not exist in this repository yet. The domain therefore
 * enforces that a readout is attested, not that the attestation came from a
 * process Lantern ran.
 */
export const LifecycleMeasurementReadoutAttestationSchema = z
  .object({
    kind: z.literal(LIFECYCLE_MEASUREMENT_READOUT_ATTESTATION_KIND),
    provider: LifecycleMeasurementProviderSchema,
    connectionId: IntegrationConnectionIdSchema,
    adapterRevision: LifecycleMeasurementAdapterRevisionSchema,
    /** Digest of the provider export the readout was normalized out of. */
    sourceSha256: Sha256Schema,
    /** Digest the normalized readout itself carries as `resultSha256`. */
    resultSha256: Sha256Schema,
  })
  .strict();
export type LifecycleMeasurementReadoutAttestation = z.infer<
  typeof LifecycleMeasurementReadoutAttestationSchema
>;

export const LifecycleMeasurementIssueSchema = z
  .object({
    code: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[a-z0-9]+(?:\.[a-z0-9_]+)*$/),
    path: z.string().min(1).max(200),
    message: z.string().min(1).max(500),
  })
  .strict();
export type LifecycleMeasurementIssue = z.infer<
  typeof LifecycleMeasurementIssueSchema
>;

export const LifecycleMeasurementDecisionKindSchema = z.enum([
  "inconclusive",
  "continue",
  "stop_harm",
  "candidate_win",
]);
export type LifecycleMeasurementDecisionKind = z.infer<
  typeof LifecycleMeasurementDecisionKindSchema
>;

/**
 * The only use a measurement decision may authorize. A `candidate_win` becomes
 * evidence for the existing experiment decision service; it never transitions
 * an experiment, promotes learning, or spends budget by itself.
 */
export const LifecycleMeasurementAllowedUseSchema = z.enum([
  "experiment_decision_evidence",
]);
export type LifecycleMeasurementAllowedUse = z.infer<
  typeof LifecycleMeasurementAllowedUseSchema
>;

export const LifecycleMeasurementDecisionSchema = z
  .object({
    decision: LifecycleMeasurementDecisionKindSchema,
    admissible: z.boolean(),
    issues: z.array(LifecycleMeasurementIssueSchema),
    allowedUses: z.array(LifecycleMeasurementAllowedUseSchema),
    evaluatorVersion: z.string().min(1).max(20),
    treatmentExposed: z.number().int().nonnegative(),
    holdoutExposed: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.decision === "candidate_win" && !value.admissible) {
      context.addIssue({
        code: "custom",
        path: ["decision"],
        message: "A candidate win must be admissible",
      });
    }
    if (value.decision === "candidate_win") {
      if (!value.allowedUses.includes("experiment_decision_evidence")) {
        context.addIssue({
          code: "custom",
          path: ["allowedUses"],
          message: "A candidate win is usable as experiment decision evidence",
        });
      }
    } else if (value.allowedUses.length > 0) {
      context.addIssue({
        code: "custom",
        path: ["allowedUses"],
        message: "Only a candidate win authorizes downstream use",
      });
    }
  });
export type LifecycleMeasurementDecision = z.infer<
  typeof LifecycleMeasurementDecisionSchema
>;

export const LifecycleMeasurementEvidenceContentSchema = z
  .object({
    schemaVersion: z.literal(LIFECYCLE_MEASUREMENT_EVIDENCE_SCHEMA_VERSION),
    evaluatorVersion: z.string().min(1).max(20),
    epistemicStatus: z.literal("inference"),
    /** The immutable plan revision this verdict was derived from. */
    planRevisionId: z.uuid(),
    planSha256: Sha256Schema,
    /** When the plan revision was committed; the precommitment anchor. */
    planDeclaredAt: IsoDateTimeSchema,
    plan: LifecycleMeasurementPlanDraftSchema,
    snapshot: LifecycleMeasurementSnapshotSchema,
    decision: LifecycleMeasurementDecisionSchema,
  })
  .strict();
export type LifecycleMeasurementEvidenceContent = z.infer<
  typeof LifecycleMeasurementEvidenceContentSchema
>;

/** Plan precommitment command issued through the operator API. */
export const LifecycleMeasurementPlanRecordRequestSchema = z
  .object({
    idempotencyKey: IdempotencyKeySchema,
    plan: LifecycleMeasurementPlanDraftSchema,
    traceId: z.uuid().optional(),
    causationId: z.uuid().nullable().optional(),
    correlationId: z.uuid().nullable().optional(),
  })
  .strict();
export type LifecycleMeasurementPlanRecordRequest = z.infer<
  typeof LifecycleMeasurementPlanRecordRequestSchema
>;

/**
 * Provider result ingest command. The plan revision is not re-declared here:
 * it must already be committed, so a result can only be measured against the
 * plan that was recorded before the experiment ran.
 */
export const LifecycleMeasurementResultIngestRequestSchema = z
  .object({
    idempotencyKey: IdempotencyKeySchema,
    snapshot: LifecycleMeasurementSnapshotSchema,
    traceId: z.uuid().optional(),
    causationId: z.uuid().nullable().optional(),
    correlationId: z.uuid().nullable().optional(),
  })
  .strict();
export type LifecycleMeasurementResultIngestRequest = z.infer<
  typeof LifecycleMeasurementResultIngestRequestSchema
>;

export const LifecycleMeasurementResultSchema = z
  .object({
    evidenceId: z.uuid(),
    decision: LifecycleMeasurementDecisionSchema,
  })
  .strict();
export type LifecycleMeasurementResult = z.infer<
  typeof LifecycleMeasurementResultSchema
>;

export const LifecycleMeasurementPlanSummarySchema = z
  .object({
    planKey: LifecycleMeasurementKeySchema,
    revision: z.number().int().positive(),
    connectionId: IntegrationConnectionIdSchema,
    journeyKey: LifecycleMeasurementKeySchema,
    journeyRevision: z.number().int().positive(),
    eligiblePopulationSha256: Sha256Schema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type LifecycleMeasurementPlanSummary = z.infer<
  typeof LifecycleMeasurementPlanSummarySchema
>;

export const LifecycleMeasurementPlanRecordResultSchema = z
  .object({
    plan: LifecycleMeasurementPlanSummarySchema,
    /** True when the revision was already committed under this key. */
    replayed: z.boolean(),
  })
  .strict();
export type LifecycleMeasurementPlanRecordResult = z.infer<
  typeof LifecycleMeasurementPlanRecordResultSchema
>;

export const LifecycleMeasurementResultSummarySchema = z
  .object({
    evidenceId: z.uuid(),
    planKey: LifecycleMeasurementKeySchema,
    planRevision: z.number().int().positive(),
    journeyKey: LifecycleMeasurementKeySchema,
    journeyRevision: z.number().int().positive(),
    provider: LifecycleMeasurementProviderSchema,
    providerSnapshotId: Sha256Schema,
    observedAt: IsoDateTimeSchema,
    status: LifecycleMeasurementSnapshotStatusSchema,
    decision: LifecycleMeasurementDecisionSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type LifecycleMeasurementResultSummary = z.infer<
  typeof LifecycleMeasurementResultSummarySchema
>;

export const LifecycleMeasurementPortfolioSchema = z
  .object({
    plans: z.array(LifecycleMeasurementPlanSummarySchema),
    results: z.array(LifecycleMeasurementResultSummarySchema),
  })
  .strict();
export type LifecycleMeasurementPortfolio = z.infer<
  typeof LifecycleMeasurementPortfolioSchema
>;
