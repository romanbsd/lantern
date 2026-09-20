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
 * never computes significance and never stores or accepts a recipient
 * identifier in a shape this contract recognizes as one — a subject-namespaced
 * handle, an address, a device token, or a digit run no version carries. The
 * names no shape separates from a measurement's own words are the exception,
 * and are stated where the pattern that draws the line is defined:
 * {@link LifecycleMeasurementSubjectReferencePattern}.
 */
export const lifecycleMeasurementCapability = "lifecycle.measurement.result";
export const lifecycleMeasurementScope = "lifecycle.measurement.write";
/**
 * Run capability of the worker handler that reads one provider aggregate for a
 * precommitted look and submits it. Distinct from the connection capability
 * above: the connection capability authorizes ingesting a normalized result,
 * while this names the work a run performs to produce one.
 */
export const lifecycleMeasurementCollectionCapability =
  "lifecycle.measurement.collect";
/** Evidence source owned by the measurement evaluator; reserved against generic writes. */
export const LIFECYCLE_MEASUREMENT_EVIDENCE_SOURCE =
  "lifecycle:measurement_result";
/**
 * Evidence source of the provider export a readout cites, and of the
 * normalized-readout attestation that vouches for it. Both are graded by the
 * evaluator, so they are named here rather than by the reader that writes them.
 */
export const LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE =
  "lifecycle:measurement_provider_export";
export const LIFECYCLE_MEASUREMENT_READOUT_SOURCE =
  "lifecycle:measurement_normalized_readout";
// The plan document gained the assignment identity the provider randomizes
// under, and the evidence document embeds the plan document, so both move: a row
// written under the old shape carries no such field and is refused by the
// version it was written under instead of being read as if it did. The snapshot
// document and the verdict's own shape are unchanged, so their versions stay
// where they were. The evaluator moves with them for its own reason: a retention
// cited before the moment the provider says it computed the result is now
// refused, so a verdict reached under the earlier rules is not the verdict these
// rules would reach and is re-derived rather than served.
export const LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION = "1.5.0";
export const LIFECYCLE_MEASUREMENT_SNAPSHOT_SCHEMA_VERSION = "1.4.0";
export const LIFECYCLE_MEASUREMENT_EVIDENCE_SCHEMA_VERSION = "1.6.0";
export const LIFECYCLE_MEASUREMENT_EVALUATOR_VERSION = "1.6.0";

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
 * The reader this revision names is provider-neutral: it reads one measurement
 * period of one provider-side experiment over a pinned HTTP contract and
 * normalizes the response into a `LifecycleMeasurementProviderAggregate`, which
 * is the half of a readout the provider supplies. What it does not do, stated
 * rather than implied: Lantern cannot tell a provider payload about another
 * population apart from the one the plan names, because it does not parse the
 * provider's own export schema — what binds a readout to the plan is the
 * reader's declared period and the plan revision the readout is graded against.
 * Lantern's own normalization is therefore attested, not independently
 * recomputed; a second reader reconciling the same period remains out of scope.
 */
export const LIFECYCLE_MEASUREMENT_ADAPTER_REVISION = "2026.09.12";
export const GROWTHBOOK_MEASUREMENT_ADAPTER_REVISION = "2026.09.20";

/** The one adapter revision whose normalized result a provider may be graded on. */
export function lifecycleMeasurementAdapterRevision(provider: string): string {
  const revision =
    provider === "growthbook"
      ? GROWTHBOOK_MEASUREMENT_ADAPTER_REVISION
      : LIFECYCLE_MEASUREMENT_ADAPTER_REVISION;
  return `${provider}@${revision}`;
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
 * The smallest arm Lantern reports a verdict on. An experiment whose arm holds
 * one assigned unit measures that unit rather than a population: the aggregate
 * then states what one person did, and the counts a verdict rests on are a
 * description of an identified individual however the metric is named. The
 * floor is a property of the measurement rather than a preference of the caller
 * who planned it, so it is enforced on the declared minimum, on the counts a
 * readout reports, and on the stored revisions an older build may have written.
 * Nothing sounder is claimed for the number: thirty is the smallest arm a
 * two-arm aggregate says anything about at all, and a caller that needs a
 * tighter bound states a larger minimum.
 */
export const LIFECYCLE_MEASUREMENT_MINIMUM_COHORT_PER_ARM = 30;

/** Mixed hex-and-digit run long enough to be an opaque device or account token. */
const LifecycleMeasurementHexTokenPattern = /^(?=.*\d)[0-9a-f]{12,}$/i;

/**
 * Metric, guardrail, or method identity. The shape rejects the lexical forms
 * recipient data arrives in — `@` and whitespace are excluded outright, every
 * dot/colon/underscore/hyphen-separated segment must carry a letter so a bare
 * account number, phone number, or `user:123` cannot pose as an identifier,
 * and a run of seven or more digits is refused as a dialable or account-length
 * number.
 *
 * The shape stops there on purpose. A metric key is a name a versioned revision
 * declares rather than free text, so whether a key names a metric is decided by
 * the catalogue that declares it, not by its spelling: `customer_voice_followup`
 * is a metric a journey may measure, `customer_alice_smith` is a recipient
 * handle, and the two are the same shape. A lexical rule that refuses the
 * handle therefore refuses the metric as well and makes a plausible
 * `user_activation_rate` unmeasurable, which is why this schema does not apply
 * {@link LifecycleMeasurementSubjectReferencePattern}. The plan store resolves
 * every metric key against the journey revision the plan measures, and every
 * result key against the plan revision that precommits it, before anything is
 * persisted: a key no catalogue declares is refused there, and a catalogued key
 * is already recorded in the revision that declares it rather than new
 * recipient data.
 */
export const LifecycleMeasurementMetricKeySchema = z
  .string()
  .trim()
  .min(2)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
  .refine(
    (value) =>
      !/\d{7}/.test(value) &&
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
        "identifier segments must contain a letter and must not carry a long digit run or an opaque token",
    },
  );

/**
 * A key that names a recipient rather than a catalogued thing: a namespace that
 * identifies people — `user`, `account`, `customer`, `recipient`, … — or the
 * contact point one is reached at — `tel`, `phone`, `mobile`, `msisdn` —
 * followed by the handle it identifies, written the way a handle is.
 * `customer-alice`, `account.alice`, `user:alice`, and `customer_alice` are
 * durable recipient
 * data once a plan is stored, and the shape cannot tell `account-alice` from a
 * plausible metric called `account-activation`, so an ambiguous key is refused
 * rather than stored: name the key after the journey or metric it measures
 * instead.
 *
 * The handle may carry several tokens, because the shape cannot separate a
 * profile name — `customer_alice_smith`, `member-alice-smith`,
 * `employee.roman.shterenzon` — from the underscored words a measurement is
 * named with, so the whole namespace is refused rather than one token count.
 *
 * Applied to the names no catalogue resolves — a plan key, a journey key, a
 * provider identity, an experiment reference — each of which is chosen by a
 * caller and persisted as written. Metric identity is the one name a catalogue
 * does resolve, so {@link LifecycleMeasurementMetricKeySchema} does not apply
 * this pattern: a metric whose words open with one of these names is admitted
 * when the revision that declares it names it, and a handle is refused because
 * no revision declares one.
 *
 * This is a filter over the shapes it can recognize, and it is not exhaustive
 * over the names a caller may choose: a bare person name written as a key —
 * `alice-smith`, with no subject namespace, no long digit run, and no opaque
 * token — is shaped exactly like the words a measurement is named with, so no
 * pattern over the value separates the two and the key is admitted. That
 * residual is deliberate and stays: what the key should be is not recoverable
 * from the key. What holds for those names is attribution rather than
 * validation — a key is only ever declared by an operator through the audited
 * precommit command, so a name that should never have been a key is traceable
 * to the operator who declared it — and this schema reports nothing about the
 * difference, nor does anything on this path refuse it.
 */
const LifecycleMeasurementSubjectReferencePattern =
  /^(?:user|usr|uid|acct|account|device|subscriber|profile|recipient|customer|contact|member|buyer|shopper|lead|patient|employee|student|guest|attendee|person|individual|identity|handle|visitor|player|tel|phone|mobile|msisdn)(?:[-._:][0-9a-z]+)+$/i;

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
 * Labels a provider writes in a version suffix to declare that the run after
 * one is a build or pre-release counter. The list is a vocabulary rather than a
 * guess at one: these are the words release tooling writes before a number, and
 * what makes a long digit run a counter is that the label says so. A run of
 * seven or more digits with nothing declaring it — `1.2.3+1234567` — stays
 * refused, because a dialable number is the shape it shares.
 */
const LifecycleMeasurementVersionLabelPattern =
  /^(?:alpha|beta|canary|ci|dev|hotfix|nightly|preview|rc|release|snapshot|build)$/i;

/**
 * Whether a suffix is a declared build counter and nothing else: one label and
 * the counter it declares, written separated (`build.1234567`) or glued
 * (`build1234567`). Only that pair is admitted — a suffix that carries anything
 * beside the counter is graded the ordinary way, so a reference written next to
 * a label (`build.555.123.4567`) is still refused, and a counter is admitted
 * whatever its digits say, because the label rather than the digits is what
 * says they are a counter.
 */
function isDeclaredBuildCounter(components: readonly string[]): boolean {
  if (components.length === 2) {
    const [label, counter] = components;
    return (
      label !== undefined &&
      counter !== undefined &&
      LifecycleMeasurementVersionLabelPattern.test(label) &&
      /^\d{1,9}$/.test(counter)
    );
  }
  if (components.length === 1) {
    const glued = /^([A-Za-z]+)(\d{1,9})$/.exec(components[0] ?? "");
    return (
      glued !== null &&
      LifecycleMeasurementVersionLabelPattern.test(glued[1] ?? "")
    );
  }
  return false;
}

/**
 * Whether a version suffix is a recipient reference rather than a build
 * identifier. A suffix is the part of a version a provider composes from
 * whatever it has to hand — a build counter, a commit, a group id — so it is
 * graded component by component the way an identifier is. A prefix does not
 * launder what follows it: `x.555.123.4567` is a telephone number one component
 * in, `x.customer-alice` is a handle behind a prefix, `customer-alice.x` is one
 * in front, and a separator does not break up an opaque token — `9f2b7c.1d4e5a6b`
 * is one commit split in two. Grading only the whole suffix or only its
 * individual components lets all four through, so every contiguous group of
 * components is graded as well, joined the way a reference is written and,
 * where a separator merely splits it, concatenated. A label glued to the
 * reference rather than separated from it — the `x` in `x555.123.4567`, the
 * `x` in `x9f2b7c1d4e5a6b` — hides it from a scan that only ever sees whole
 * components, so each group is also graded with its ends' letter runs cut back
 * one letter at a time.
 */
function isReferenceVersionSuffix(suffix: string): boolean {
  const components = suffix.split(/[.-]/);
  // A separator that opens, closes, or doubles leaves a component naming
  // nothing, which no build identifier does.
  if (components.some((component) => component.length === 0)) return true;
  // The one suffix that is not graded as a reference is a declared counter:
  // a build label and the number it labels. Grading it the way an unlabelled
  // run is graded refuses `1.2.3+build.1234567`, which is a version a release
  // pipeline really writes, and admitting an unlabelled run instead would admit
  // a seven-digit local number.
  if (isDeclaredBuildCounter(components)) return false;
  return spellsReference(components);
}

/**
 * Whether any contiguous group of components spells a reference, as written and
 * with a label glued to the group's ends cut back: cutting one letter at a time
 * from the first component's leading letter run and the last component's
 * trailing letter run, over the group as one list rather than each component on
 * its own. Grading the flattened per-component variants separately loses the
 * alignment and admits `555.123.4567x`, whose reference only appears once the
 * last component's label is cut and the group is joined.
 */
function spellsReference(components: readonly string[]): boolean {
  for (let start = 0; start < components.length; start += 1) {
    for (let end = start + 1; end <= components.length; end += 1) {
      for (const variant of labelledGroupVariants(
        components.slice(start, end),
      )) {
        if (matchesReferenceShape(variant)) return true;
      }
    }
  }
  return false;
}

/**
 * One group as a provider could have written it: the components as written and
 * with a leading label cut from the first component and a trailing label cut
 * from the last, one letter at a time, so where the provider's build label ends
 * and the reference it labels begins does not have to be known — `customer` is
 * itself all letters, so any letter of the run could be the boundary.
 */
function labelledGroupVariants(group: readonly string[]): string[][] {
  const first = group[0];
  const last = group[group.length - 1];
  if (first === undefined || last === undefined) return [];
  const leading = /^[A-Za-z]+/.exec(first)?.[0].length ?? 0;
  const trailing = /[A-Za-z]+$/.exec(last)?.[0].length ?? 0;
  const variants: string[][] = [];
  for (let cut = 0; cut <= leading; cut += 1) {
    for (let rest = 0; rest <= trailing; rest += 1) {
      const trimmed = group.map((component, index) => {
        let value = component;
        if (index === 0) value = value.slice(cut);
        if (index === group.length - 1) {
          value = value.slice(0, value.length - rest);
        }
        return value;
      });
      if (trimmed.every((component) => component.length > 0)) {
        variants.push(trimmed);
      }
    }
  }
  return variants;
}

/**
 * Whether these components, taken as one written reference, are one: a single
 * component that is an opaque token or a number too long to be a counter, a run
 * split across components but concatenated as the token it is, or a component
 * group joined the way a telephone number or a handle is written.
 */
function matchesReferenceShape(components: readonly string[]): boolean {
  if (
    components.some(
      (component) =>
        LifecycleMeasurementHexTokenPattern.test(component) ||
        // A run this long is a number the provider echoed, not a counter —
        // unless it is a build stamp, which a suffix may carry at any length.
        (/^\d{7,9}$/.test(component) && !isBuildStamp(component)),
    )
  ) {
    return true;
  }
  if (
    components.length > 1 &&
    LifecycleMeasurementHexTokenPattern.test(components.join(""))
  ) {
    return true;
  }
  for (const joined of [components.join("."), components.join("-")]) {
    if (LifecycleMeasurementIdentifierNumberPattern.test(joined)) return true;
    if (LifecycleMeasurementSubjectReferencePattern.test(joined)) return true;
  }
  return false;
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
 * digits say. A prefix does not launder the reference, because a suffix is
 * graded at every component boundary and across adjacent components:
 * `1.2.3+x.555.123.4567`, `1.2.3+x.customer-alice`, `1.2.3+customer-alice.x`,
 * and `1.2.3+9f2b7c.1d4e5a6b` are refused too, and neither does a label glued
 * to the reference rather than separated from it: `1.2.3+x555.123.4567`,
 * `1.2.3+xcustomer-alice`, and `1.2.3+x9f2b7c1d4e5a6b` are graded the same way,
 * as are the same glues on the other end — `1.2.3+555.123.4567x`,
 * `1.2.3+9f2b7c1d4e5a6bx`.
 *
 * A suffix that is one build label and the counter it declares — `1.2.3+build.1234567`,
 * `1.2.3+build1234567`, `1.2.3+ci.1234567` — is admitted, because the label is
 * what says the run beside it is a counter rather than a number the provider
 * echoed; a run of that length with nothing declaring it stays refused. The
 * labels are a vocabulary the domain fixes rather than a shape it infers, so
 * the value stored here is the normalized form: the pinned adapter of
 * `@lantern/adapters` grades every provider answer against this schema, so a
 * provider that writes a suffix outside the vocabulary is refused at the read
 * boundary rather than stored with whatever its own syntax carried.
 *
 * This is a refusal of everything the grading can recognise, not a proof of
 * privacy: a suffix is a string the provider composes, so every string this
 * admits could also have been written as a build label, and a reference cut out
 * of the middle of a component, or written entirely in letters, is not
 * distinguishable from a label. A provider that writes a label before a number
 * it did not intend as a counter is admitted, and the vocabulary is what bounds
 * that rather than a shape. Nothing in this repository provides the catalogue
 * that would settle it, and the version is not what a verdict rests on — the
 * committed plan revision and the connection it names are — so the residual is
 * stated here rather than implied.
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
  "bayesian_credible_interval",
  "two_proportion_z_test",
  "welch_t_test",
  "mann_whitney_u_test",
  "sequential_z_test",
]);
export type LifecycleMeasurementSignificanceMethod = z.infer<
  typeof LifecycleMeasurementSignificanceMethodSchema
>;

/**
 * Catalogued keys: journey, plan, and metric identities are names, never tokens.
 *
 * The shape is the journey key a revision declares plus the hygiene a name that
 * a caller chooses and this domain persists as written needs. A key is not
 * merely stored: it names the row in audit, progress, and adapter logs and
 * travels to the provider as a query parameter, so a run of seven or more
 * digits written into one — a telephone or account number, the shape a key
 * would never legitimately need — is refused here exactly as
 * {@link LifecycleMeasurementProviderSchema} refuses it, and the namespaces that
 * identify a person's contact point rather than a thing are refused as
 * recipient references.
 */
export const LifecycleMeasurementKeySchema = LifecycleJourneyKeySchema.refine(
  (value) =>
    /[a-z]/i.test(value) &&
    !/\d{7}/.test(value) &&
    !LifecycleMeasurementHexTokenPattern.test(value) &&
    !LifecycleMeasurementSubjectReferencePattern.test(value),
  {
    message:
      "key must contain a letter, must not carry a long digit run or an opaque token, and must not name a recipient",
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

/**
 * Provider-side identity of the experiment a connection's plan reads. The
 * generic integration connection accepts any bounded string, because a
 * connection may name a property, a mailbox, or a page; at the measurement
 * boundary that value becomes the experiment asked of the provider and is
 * retained with the export a readout cites, so here it has to name an
 * experiment rather than whoever the connection happened to be configured
 * with. An email address, a telephone or account number, and every character
 * recipient data arrives in are excluded outright, and the whole reference is
 * graded the way a version suffix is: every contiguous group of its components
 * is tested for a telephone-shaped number, a handle behind a subject namespace
 * — `experiment/customer-alice` is one however the path is written — an opaque
 * token, or a number too long to be anything but an account.
 *
 * The residual is stated rather than implied, and it is not narrow. Two shapes
 * a caller composes are admitted because this grading cannot tell them from an
 * experiment a provider named that way, and no lexical rule can: an opaque
 * token — `opaque-xQ7wE9rT2yU8` — and a bare name with no namespace and no
 * digits — `alice`, and `experiment/alice` with it. `experiment/customer-alice`
 * is refused, because the namespace a handle is written behind is a shape the
 * grading knows; `alice` is admitted, because a name on its own is also what a
 * provider calls an experiment. What bounds the exposure is that the reference
 * is never durable: it reaches the provider query, and the log line, the
 * retained export, and the plan revision carry only
 * `lifecycleMeasurementExperimentSha256` of it, which is computed from the
 * experiment the connection names rather than from a caller's copy of the text.
 * A caller that needs the identity itself to be trusted rather than merely
 * unretained needs an adapter-owned experiment catalogue, which this repository
 * does not have.
 */
export const LifecycleMeasurementExperimentReferenceSchema = z
  .string()
  .trim()
  .min(2)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/)
  .refine(
    (value) =>
      /[a-z]/i.test(value) &&
      !/\d{7}/.test(value) &&
      !spellsReference(value.split(/[._:/-]/)),
    {
      message:
        "an experiment reference must contain a letter, must not carry a long digit run, and must not name a recipient in any of its parts",
    },
  );
export type LifecycleMeasurementExperimentReference = z.infer<
  typeof LifecycleMeasurementExperimentReferenceSchema
>;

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
    metricKey: LifecycleMeasurementMetricKeySchema,
    direction: LifecycleMeasurementDirectionSchema,
  })
  .strict();
export type LifecycleMeasurementPrimaryMetric = z.infer<
  typeof LifecycleMeasurementPrimaryMetricSchema
>;

export const LifecycleMeasurementGuardrailSchema = z
  .object({
    metricKey: LifecycleMeasurementMetricKeySchema,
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
const LifecycleMeasurementPlanObjectSchema = z
  .object({
    planKey: LifecycleMeasurementKeySchema,
    revision: z.number().int().positive().max(1_000_000),
    connectionId: IntegrationConnectionIdSchema,
    journeyKey: LifecycleMeasurementKeySchema,
    journeyRevision: z.number().int().positive().max(1_000_000),
    /**
     * The provider-side experiment this plan predicts about, as the digest of
     * the identity the connection named when the plan was committed.
     *
     * Derived rather than declared: the recording service reads it from the
     * connection, so a caller cannot precommit one experiment and be measured
     * against another. It is stored rather than recomputed because an
     * integration connection's identity can be updated in place, and a plan
     * that resolved its experiment at read time would silently follow the
     * identity to a different experiment than the one it predicted about. Every
     * read of the plan therefore compares the connection's identity against
     * this digest and refuses when they differ, which is what makes the plan a
     * prediction about a specific experiment.
     */
    experimentSha256: Sha256Schema,
    eligiblePopulationSha256: Sha256Schema,
    assignedUnit: LifecycleMeasurementAssignedUnitSchema,
    allocation: LifecycleMeasurementAllocationSchema,
    assignmentMethod: LifecycleMeasurementAssignmentMethodSchema,
    /**
     * The identity of the assignment the arms are drawn from, as the provider
     * names it: an opaque digest over the provider's immutable experiment
     * revision, the assignment rule and the version or seed material it is run
     * with, the treatment/holdout mapping, and the allocation. Declared by the
     * plan's author from the provider's own record of the configuration it
     * randomized under, alongside the population and unit it randomized.
     *
     * Nothing else here identifies that assignment. A provider can report the
     * same population, unit, allocation, and method while aggregating units
     * that a different seed, a different rule version, or a different arm
     * mapping put in the other arm, and every field the answer is compared on
     * would still agree. The plan precommits what the arms must have been drawn
     * from, so a result drawn from anything else states another identity and is
     * refused instead of being relabeled as the planned assignment.
     *
     * The digest has to be the provider's rather than one this repository
     * computed out of these fields: a digest of the plan would restate the
     * precommitment and identify nothing. Nor does the read send it — an
     * identity the read hands over is one an answer can only echo back — so
     * what an answer states is the assignment the provider says it aggregated
     * under, and the two statements are held to each other rather than one of
     * them being read off the other. Whoever records the plan is the party that
     * obtained the digest, so the one thing this cannot establish is that it
     * names a real provider configuration; what it does establish is that the
     * answer's assignment was fixed before the data was seen, and that a
     * provider answering for another assignment fails closed.
     */
    assignmentConfigurationSha256: Sha256Schema,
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
    /**
     * The sample the plan requires of each arm before a verdict may rest on it.
     * Caller-declared, and floored: a plan may demand more than the cohort
     * floor and may not demand less, because the floor is what keeps an arm
     * from being one person.
     */
    minimumSamplePerArm: z
      .number()
      .int()
      .min(LIFECYCLE_MEASUREMENT_MINIMUM_COHORT_PER_ARM)
      .max(1_000_000_000),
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
  .strict();

/**
 * The consistency a plan's own timeline has to satisfy, applied to the stored
 * plan and to the declaration a caller submits.
 *
 * The windows fix how long each analysis measures, so whether the plan can
 * carry out its own stop rule is a property of the plan alone. A plan its
 * windows cannot carry out would never settle: an unreachable horizon or an
 * off-cadence readout can only ever report that the stop rule was not reached,
 * and the experiment would stay open with no analysis that could close it.
 */
function refineLifecycleMeasurementPlan(
  plan: Pick<
    z.infer<typeof LifecycleMeasurementPlanObjectSchema>,
    | "exposureWindowHours"
    | "conversionWindowHours"
    | "stopRule"
    | "primaryMetric"
    | "guardrails"
    | "allocation"
    | "sampleRatioTolerancePercent"
  >,
  context: z.RefinementCtx,
): void {
  // A sample-ratio tolerance that reaches the smaller arm's own share refuses
  // nothing: the observed share of that arm can move by its whole size — every
  // unit assigned to the other arm — and still sit inside the tolerance, so the
  // plan would precommit a check its own worst case passes. The bound is the
  // smaller share rather than the schema's 100, because what makes the check
  // worth precommitting is that some splits fail it.
  const smallerSharePercent = Math.min(
    plan.allocation.treatmentPercent,
    plan.allocation.holdoutPercent,
  );
  if (plan.sampleRatioTolerancePercent >= smallerSharePercent) {
    context.addIssue({
      code: "custom",
      path: ["sampleRatioTolerancePercent"],
      message: `A sample-ratio tolerance of ${String(plan.sampleRatioTolerancePercent)} percent admits any split of a ${String(smallerSharePercent)} percent arm, so it refuses nothing`,
    });
  }
  // A metric cannot be its own guardrail: the plan's primary values are read
  // from the arms and its guardrail values from the provider's guardrail
  // report, so one key in both places states two values for one measurement and
  // nothing compares them. A caller could submit a winning primary reading and
  // a harmless guardrail copy of the same key, and the harm check would grade
  // the copy rather than the reading the verdict rests on.
  if (
    plan.guardrails.some(
      (guardrail) => guardrail.metricKey === plan.primaryMetric.metricKey,
    )
  ) {
    context.addIssue({
      code: "custom",
      path: ["guardrails"],
      message: `Guardrails must not repeat the primary metric ${plan.primaryMetric.metricKey}`,
    });
  }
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
  // Analyses have to cover distinct periods. What makes them distinct is the
  // interval reaching as far as the measured span, not the span dividing the
  // interval: a 72-hour window read every 96 hours measures three separate
  // periods, while a 96-hour window read every 72 hours re-measures what the
  // previous look already saw.
  if (plannedLooks > 1 && analysisIntervalHours < measuredHours) {
    context.addIssue({
      code: "custom",
      path: ["stopRule", "analysisIntervalHours"],
      message: `Analyses spaced ${String(analysisIntervalHours)} hours apart would re-measure a period an earlier analysis already measured`,
    });
  }
}

export const LifecycleMeasurementPlanDraftSchema =
  LifecycleMeasurementPlanObjectSchema.superRefine(
    refineLifecycleMeasurementPlan,
  );
export type LifecycleMeasurementPlanDraft = z.infer<
  typeof LifecycleMeasurementPlanDraftSchema
>;

/**
 * What a caller declares when it precommits a plan revision: the stored plan
 * without the identity the recording service derives from the connection. The
 * fields a caller cannot be trusted to state are not in the shape it submits,
 * so there is nothing to validate away.
 *
 * Derived from the object schema rather than by omitting from the draft, and
 * refined with the same function: zod refuses `.omit()` on a schema that
 * carries refinements, and the declaration has to be graded by the same rules
 * the stored plan is — a declaration whose windows cannot carry out its stop
 * rule is refused on the wire rather than only once the recording service has
 * composed it.
 */
export const LifecycleMeasurementPlanDeclarationSchema =
  LifecycleMeasurementPlanObjectSchema.omit({
    experimentSha256: true,
  }).superRefine(refineLifecycleMeasurementPlan);
export type LifecycleMeasurementPlanDeclaration = z.infer<
  typeof LifecycleMeasurementPlanDeclarationSchema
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
    metricKey: LifecycleMeasurementMetricKeySchema,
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
    /**
     * Provider-native stop-rule verdict when its public result contract exposes
     * one. `null` means the provider returned statistics but no stop-rule
     * verdict; it must never be inferred by an adapter. Lantern's own
     * precommitted look policy remains authoritative either way.
     */
    stopRuleSatisfied: z.boolean().nullable(),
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
     * Digest of the retained export record this result was read from — the
     * payload the citation names, over which the record's own content digest
     * and the readout below are both taken. It is graded, not trusted: a cited
     * source record carrying this digest has to hold that payload, and the
     * record has to declare the digest of the provider answer it was projected
     * from, which a provider observation from the provider that owns the plan's
     * connection attests. A result therefore cannot cite unrelated records or
     * records Lantern authored.
     *
     * The export is this repository's projection of the answer rather than the
     * answer's own bytes: the recipient-shaped reference the provider echoed is
     * replaced by a digest. What the provider vouches for is the answer it
     * gave, named by the `providerResponseSha256` the record declares, so no
     * record's own content digest stands in for a provider observation.
     *
     * Known limitations, stated rather than implied: the digest binds a result
     * to a payload those records attest, not to the population, unit, or
     * account the payload covers. Lantern does not parse provider export
     * schemas, so a provider payload for another population cannot be told
     * apart from the one the plan names; what is enforced is that the plan's
     * population digest is the journey revision's own recorded audience
     * selection, that the assignment configuration the answer states is the
     * plan's precommitted one, that some provider observation from the
     * connection's provider vouches for the answer the result names, and that a
     * catalogued adapter revision the connection is pinned to produced the
     * normalized result.
     */
    sourceSha256: Sha256Schema,
    /**
     * Canonical digest of the normalized readout this aggregate claims: the
     * numbers, bounds, and provider metadata below, digested without the
     * citations that vouch for them. It is graded, not trusted — it has to be
     * the digest of the readout the snapshot itself carries, and a cited
     * `LifecycleMeasurementReadoutAttestation` record has to bind this digest
     * to the connection's provider, connection, adapter revision, and export
     * digest, and to derive from the export record the provider observed.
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
    primaryMetricKey: LifecycleMeasurementMetricKeySchema,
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
    // The same key cannot be the measurement the verdict rests on and a
    // guardrail: the arms carry one value for it and the guardrail report
    // another, and nothing reconciles the two.
    if (
      value.result?.guardrails.some(
        (guardrail) => guardrail.metricKey === value.primaryMetricKey,
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["result", "guardrails"],
        message: `Result must not report the primary metric ${value.primaryMetricKey} as a guardrail`,
      });
    }
    assertMeasuresAgree(value, context);
  });
export type LifecycleMeasurementSnapshot = z.infer<
  typeof LifecycleMeasurementSnapshotSchema
>;

/**
 * A status, its arm counts, and its provider result have to describe the same
 * measurement: a provider that never produced a result cannot report one, and a
 * measured readout without the result it measured is not a measurement at all.
 * Shared by the snapshot and the provider aggregate so a reader cannot build a
 * shape the record that grades it would refuse.
 */
function assertMeasuresAgree(
  value: {
    status: LifecycleMeasurementSnapshotStatus;
    arms: LifecycleMeasurementArms;
    result: LifecycleMeasurementProviderResult | null;
  },
  context: z.RefinementCtx,
): void {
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
        counts.conversions !== 0 ||
        // A metric value is an observation of the metric, so a status that says
        // nothing was observed cannot carry one: the record would state that no
        // data was collected and, in the same breath, a number collected from
        // it, and the number would outlive the reader that wrote it.
        counts.metricValue !== 0
      ) {
        context.addIssue({
          code: "custom",
          path: ["arms", arm],
          message:
            "no_data snapshots must not carry arm counts or a metric value",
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
}

/**
 * The provider-supplied half of a normalized readout: what a pinned adapter
 * reader returns for one measurement period, before Lantern binds it to the
 * plan revision that fixed the period, the population, and the metric. It
 * carries no identity of its own — the configuration it was computed for is
 * stated once, by the envelope around it, and the identity a readout declares
 * comes from there rather than from a claim made twice — no `adapterRevision`,
 * because which normalizer read the export is a property of the reader Lantern
 * ran, and no `sourceSha256`, because the digest of the payload is taken by the
 * reader over the bytes it retained rather than accepted from the provider's
 * claim about its own response.
 */
export const LifecycleMeasurementProviderAggregateSchema = z
  .object({
    providerSnapshotId: Sha256Schema,
    /** When the provider computed the export this aggregate reports. */
    observedAt: IsoDateTimeSchema,
    status: LifecycleMeasurementSnapshotStatusSchema,
    arms: LifecycleMeasurementArmsSchema,
    result: LifecycleMeasurementProviderResultSchema.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    assertMeasuresAgree(value, context);
    // A calculation cannot postdate the export that reports it: a result whose
    // `computedAt` follows the instant the provider drew the aggregate was not
    // in it, so the reader read something other than what it claims.
    const observedAtMs = Date.parse(value.observedAt);
    const computedAtMs =
      value.result === null ? Number.NaN : Date.parse(value.result.computedAt);
    if (
      Number.isFinite(observedAtMs) &&
      Number.isFinite(computedAtMs) &&
      computedAtMs > observedAtMs
    ) {
      context.addIssue({
        code: "custom",
        path: ["result", "computedAt"],
        message:
          "A provider aggregate cannot report a result computed after the export it was read from",
      });
    }
  });
export type LifecycleMeasurementProviderAggregate = z.infer<
  typeof LifecycleMeasurementProviderAggregateSchema
>;

/**
 * The configuration a provider answer says it computed for. The measured half
 * of an answer cannot be checked against anything Lantern holds — it is the
 * provider's, and nothing here can recompute it — but what the answer is
 * *about* can be: the plan revision it was read for, the metric it aggregated,
 * the population, assignment, and unit it aggregated over, and the experiment
 * and period it covers. An answer that states another configuration is refused rather than
 * relabeled, which is the only way a normalization mistake becomes visible:
 * arms and a conversion count raised for the wrong metric are otherwise
 * indistinguishable from the measurement the plan predicted.
 *
 * The digest is the identity of the record the answer was read for, and the
 * named fields are what an adapter validates it against — a digest alone
 * establishes that the answer claims the requested revision, not what it
 * computed.
 */
export const LifecycleMeasurementProviderConfigurationSchema = z
  .object({
    planKey: LifecycleMeasurementKeySchema,
    planRevision: z.number().int().positive().max(1_000_000),
    planRevisionSha256: Sha256Schema,
    primaryMetricKey: LifecycleMeasurementMetricKeySchema,
    eligiblePopulationSha256: Sha256Schema,
    assignedUnit: LifecycleMeasurementAssignedUnitSchema,
    assignmentMethod: LifecycleMeasurementAssignmentMethodSchema,
    /**
     * The assignment the arms were produced under, as the provider names it:
     * the identity the plan precommitted, stated by the answer so a reader can
     * refuse a result computed for another assignment rather than relabel it.
     * The method above says how units are assigned; this says which assignment
     * was made, which is what the arms are counts of. Unlike the fields above,
     * the read never sends it: it is the provider's statement of its own
     * randomized configuration rather than one the reader asked for and can be
     * handed back, so the caller can hold the answer to the plan the read named
     * instead of to something the read itself supplied.
     */
    assignmentConfigurationSha256: Sha256Schema,
  })
  .strict();
export type LifecycleMeasurementProviderConfiguration = z.infer<
  typeof LifecycleMeasurementProviderConfigurationSchema
>;

/**
 * The envelope one aggregate read answers with: the experiment, period, and
 * configuration the provider answered for, stated back so a reader can refuse a
 * response about another experiment, period, metric, population, unit, or
 * assignment method rather than relabel it, and the normalized aggregate
 * itself. The assignment identity is stated by the answer rather than sent by
 * the read, so it is held to the plan the read named rather than to the read's
 * own request.
 *
 * This is the provider's own answer, held in memory long enough to grade it and
 * project it — it is not what is retained. `experiment` is the raw identity the
 * connection was configured with, and while it is transient it may be a
 * recipient reference, so what reaches a log or durable storage is the
 * projection below.
 */
export const LifecycleMeasurementProviderResultEnvelopeSchema = z
  .object({
    experiment: LifecycleMeasurementExperimentReferenceSchema,
    configuration: LifecycleMeasurementProviderConfigurationSchema,
    periodStart: IsoDateTimeSchema,
    periodEnd: IsoDateTimeSchema,
    conversionWindowEnd: IsoDateTimeSchema,
    aggregate: LifecycleMeasurementProviderAggregateSchema,
  })
  .strict();
export type LifecycleMeasurementProviderResultEnvelope = z.infer<
  typeof LifecycleMeasurementProviderResultEnvelopeSchema
>;

/**
 * The validated projection of one provider answer, which is what a readout
 * cites and what durable storage retains. The experiment is carried as the
 * digest of the reference the read was made for rather than the reference
 * itself: the identity is caller configuration and may be an address, a
 * telephone number, or an account number in a connection nobody graded, but a
 * digest of it is not reversible into one and still answers which experiment a
 * verdict measured. The evaluation compares this digest with the one the plan
 * revision precommitted.
 *
 * The configuration the answer stated is retained beside it rather than dropped:
 * the readout a snapshot declares takes its identity from here, and evidence
 * that carries the numbers without carrying what they were computed for would
 * leave the identity resting on the reader that projected them.
 *
 * `providerResponseSha256` is the digest of the answer as it was validated,
 * before this projection: the provider's own statement, with the experiment
 * reference in it and none of the renaming above. It is what the record's
 * provenance attests as the upstream observation, because the provider neither
 * emitted nor observed the projection — a digest of a payload this repository
 * composed cannot be a provider's account of what it answered, and a record
 * that recorded one as upstream would rest a verdict on an attestation
 * stronger than the evidence supports. The digest is not reversible into the
 * reference it covers, and the record still carries only the projection.
 */
export const LifecycleMeasurementProviderExportSchema = z
  .object({
    experimentSha256: Sha256Schema,
    providerResponseSha256: Sha256Schema,
    configuration: LifecycleMeasurementProviderConfigurationSchema,
    periodStart: IsoDateTimeSchema,
    periodEnd: IsoDateTimeSchema,
    conversionWindowEnd: IsoDateTimeSchema,
    aggregate: LifecycleMeasurementProviderAggregateSchema,
  })
  .strict();
export type LifecycleMeasurementProviderExport = z.infer<
  typeof LifecycleMeasurementProviderExportSchema
>;

/**
 * The one field of a retained export that a provider observation is held to: the
 * digest of the answer the record was projected from.
 *
 * It is read from the record's content on its own rather than through the export
 * schema, because whether the rest of the record is a well-formed export is
 * graded where the record is reconciled with the readout, and a record whose
 * payload does not reconcile is refused there: the question this answers is only
 * which provider answer the record says it was projected from, so that an
 * observation attesting that answer can be required. A record that declares no
 * such digest declares nothing, whatever else its content holds.
 */
export const LifecycleMeasurementProviderResponseDeclarationSchema =
  z.looseObject({ providerResponseSha256: Sha256Schema });

/** Content kind of a structured normalized-readout attestation record. */
export const LIFECYCLE_MEASUREMENT_READOUT_ATTESTATION_KIND =
  "lifecycle.measurement.readout_attestation";

/**
 * What Lantern's reader records about one normalized readout: not that some
 * export existed, but which provider, connection, adapter revision, export
 * digest, and normalized-readout digest it observed together. The evaluator
 * requires one cited record carrying exactly this content, authored by a
 * service or an agent rather than an operator, and that record has to derive
 * from the export record whose declared answer the provider observed. The
 * record is not itself a provider observation and cannot claim to be one: the
 * reader computed the readout digest it names, so a provenance edge attributing
 * this content to the provider is refused. What the provider vouched for is the
 * answer the export was projected from, and the chain runs through the export. It binds the connection and adapter revision as values
 * rather than relying on the surrounding snapshot fields agreeing by luck.
 *
 * The residual is stated rather than implied: the domain enforces that a
 * readout is attested by a record derived from a provider-attested export, not
 * that the numbers were re-derived from the export by a second Lantern process.
 * The pinned reader in `@lantern/adapters` is what produces this content in the
 * worker, and a reconciliation that recomputes the readout independently of
 * that reader remains out of scope.
 */
export const LifecycleMeasurementReadoutAttestationSchema = z
  .object({
    kind: z.literal(LIFECYCLE_MEASUREMENT_READOUT_ATTESTATION_KIND),
    provider: LifecycleMeasurementProviderSchema,
    connectionId: IntegrationConnectionIdSchema,
    adapterRevision: LifecycleMeasurementAdapterRevisionSchema,
    /**
     * Digest of the retained export record the readout was normalized out of:
     * the record's own content, which is this repository's projection of the
     * provider's answer rather than the answer itself.
     */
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
    // The declaration, not the stored plan: the experiment identity is read
    // from the connection by the recording service rather than submitted.
    plan: LifecycleMeasurementPlanDeclarationSchema,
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

/**
 * Agent-run input for reading one provider aggregate through a
 * capability-scoped connection and submitting it as a normalized readout.
 *
 * `lookIndex` selects which of the plan's precommitted analyses to read. The
 * period a look measures is derived from the plan revision's declared timeline
 * rather than supplied here, so a run cannot ask for a period the plan never
 * precommitted, and the evaluator re-derives the same schedule before it grades
 * the readout. The plan identity and every window are taken from the committed
 * revision; nothing in a run's input can restate them.
 */
export const LifecycleMeasurementCollectionInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    planKey: LifecycleMeasurementKeySchema,
    planRevision: z.number().int().positive().max(1_000_000),
    lookIndex: z
      .number()
      .int()
      .positive()
      .max(LIFECYCLE_MEASUREMENT_MAX_PLANNED_LOOKS),
  })
  .strict();
export type LifecycleMeasurementCollectionInput = z.infer<
  typeof LifecycleMeasurementCollectionInputSchema
>;

export const LifecycleMeasurementResultSchema = z
  .object({
    evidenceId: z.uuid(),
    decision: LifecycleMeasurementDecisionSchema,
    /**
     * Whether this submission admitted a result or answered with one that had
     * already committed. The verdict of a replay is the same verdict, so the
     * bit is not part of what was decided: it is reported beside it so a
     * transport can answer a retry without claiming to have recorded a second
     * result, the way a replayed plan revision is answered.
     */
    replayed: z.boolean(),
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
