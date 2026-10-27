import {
  EveUsageAccountingSchema,
  EveUsageObservationSchema,
  EveUsageSchema,
  type EveUsage,
  type EveUsageAccounting,
  type EveUsageObservation,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/db";

export type EveUsageState = {
  usage: EveUsage;
  accounting: EveUsageAccounting;
};

export type NormalizeEveUsageInput = {
  kind: "step" | "cumulative";
  usage: unknown;
  requestedModel: string;
  observedModel?: string | null;
  stepIndex?: number | null;
  pricing: EveUsageObservation["pricing"];
};

export function normalizeEveUsageObservation(
  input: NormalizeEveUsageInput,
): EveUsageObservation {
  const pricingDigest = canonicalSha256({
    model: input.pricing.model,
    inputMicrosPerMillionTokens: input.pricing.inputMicrosPerMillionTokens,
    outputMicrosPerMillionTokens: input.pricing.outputMicrosPerMillionTokens,
  });
  if (input.pricing.pricingSha256 !== pricingDigest)
    throw new TypeError("Eve model usage pricing digest is invalid");
  const raw = isRecord(input.usage) ? input.usage : {};
  return EveUsageObservationSchema.parse({
    version: 1,
    source: "eve",
    kind: input.kind,
    requestedModel: input.requestedModel,
    observedModel: input.observedModel ?? null,
    stepIndex: safeCounter(input.stepIndex),
    inputTokens: safeCounter(raw.inputTokens),
    outputTokens: safeCounter(raw.outputTokens),
    cacheReadTokens: safeCounter(raw.cacheReadTokens),
    cacheWriteTokens: safeCounter(raw.cacheWriteTokens),
    reportedCostMicros: costMicros(raw.costUsd),
    pricing: input.pricing,
  });
}

export function reduceEveUsage(
  previous: EveUsageState,
  fact: EveUsageObservation,
): EveUsageState {
  const prior = EveUsageSchema.parse(previous.usage);
  const metadata = EveUsageAccountingSchema.parse(previous.accounting);
  const valid = EveUsageObservationSchema.parse(fact);

  if (valid.kind === "cumulative") {
    const completeTokens = [
      valid.inputTokens,
      valid.outputTokens,
      valid.cacheReadTokens,
      valid.cacheWriteTokens,
    ].every((value) => value !== null);
    const usage = completeTokens
      ? {
          inputTokens: valid.inputTokens ?? 0,
          outputTokens: valid.outputTokens ?? 0,
          cacheReadTokens: valid.cacheReadTokens ?? 0,
          cacheWriteTokens: valid.cacheWriteTokens ?? 0,
          costMicros: prior.costMicros,
        }
      : prior;
    const tokenCoverage = completeTokens
      ? "complete"
      : someToken(valid)
        ? "partial"
        : metadata.hasUsage
          ? metadata.tokenCoverage
          : "unknown";

    if (valid.reportedCostMicros !== null) {
      return {
        usage: EveUsageSchema.parse({
          ...usage,
          costMicros: valid.reportedCostMicros,
        }),
        accounting: {
          version: 1,
          hasUsage: true,
          tokenCoverage,
          costSource: "eve_reported",
          costComplete: true,
        },
      };
    }

    const sameCompleteTotals =
      completeTokens &&
      metadata.costComplete &&
      metadata.costSource === "configured_rate_estimate" &&
      usage.inputTokens === prior.inputTokens &&
      usage.outputTokens === prior.outputTokens;
    return {
      usage,
      accounting: {
        version: 1,
        hasUsage: true,
        tokenCoverage,
        costSource: sameCompleteTotals
          ? "configured_rate_estimate"
          : metadata.hasUsage
            ? metadata.costSource
            : "unknown",
        costComplete:
          sameCompleteTotals ||
          (metadata.costComplete &&
            metadata.costSource === "eve_reported" &&
            completeTokens &&
            usage.inputTokens === prior.inputTokens &&
            usage.outputTokens === prior.outputTokens),
      },
    };
  }

  const next = addKnownTokens(prior, valid);
  const estimatedStep =
    valid.inputTokens !== null &&
    valid.outputTokens !== null &&
    (valid.observedModel === valid.pricing.model ||
      // Eve qualifies OpenAI model IDs with its provider namespace. Keep the
      // raw observation, and accept only this explicit transport prefix.
      (!valid.pricing.model.includes("/") &&
        valid.observedModel === `openai/${valid.pricing.model}`))
      ? price(valid.inputTokens, valid.outputTokens, valid)
      : null;
  let costMicros: number;
  let costSource: EveUsageAccounting["costSource"];
  let costComplete: boolean;
  if (valid.reportedCostMicros !== null) {
    const combined = safeAdd(next.costMicros, valid.reportedCostMicros);
    if (combined === null) {
      costMicros = next.costMicros;
      costSource = "unknown";
      costComplete = false;
    } else {
      costMicros = combined;
      costSource =
        metadata.hasUsage && metadata.costSource === "configured_rate_estimate"
          ? "configured_rate_estimate"
          : "eve_reported";
      costComplete = metadata.hasUsage
        ? metadata.costComplete && metadata.costSource !== "unknown"
        : true;
    }
  } else if (estimatedStep !== null) {
    const combined = safeAdd(next.costMicros, estimatedStep);
    if (combined === null) {
      costMicros = next.costMicros;
      costSource = "unknown";
      costComplete = false;
    } else {
      costMicros = combined;
      costSource = "configured_rate_estimate";
      costComplete = metadata.costComplete;
    }
  } else {
    costMicros = next.costMicros;
    costSource = metadata.hasUsage ? metadata.costSource : "unknown";
    costComplete = false;
  }

  const allStepTokensKnown = [
    valid.inputTokens,
    valid.outputTokens,
    valid.cacheReadTokens,
    valid.cacheWriteTokens,
  ].every((value) => value !== null);
  return {
    usage: EveUsageSchema.parse({ ...next, costMicros }),
    accounting: {
      version: 1,
      hasUsage: true,
      tokenCoverage:
        allStepTokensKnown &&
        countersDidNotOverflow(prior, valid) &&
        (!metadata.hasUsage || metadata.tokenCoverage === "complete")
          ? "complete"
          : someToken(valid)
            ? "partial"
            : metadata.hasUsage && metadata.tokenCoverage === "partial"
              ? "partial"
              : "unknown",
      costSource,
      costComplete,
    },
  };
}

export function finalizeEveUsage(
  state: EveUsageState,
  precallEstimate: number,
): EveUsageState {
  const usage = EveUsageSchema.parse(state.usage);
  const accounting = EveUsageAccountingSchema.parse(state.accounting);
  if (accounting.costComplete && accounting.hasUsage)
    return { usage, accounting };
  const estimate = safeCounter(precallEstimate);
  if (estimate === null) throw new TypeError("Invalid pre-call usage estimate");
  return {
    usage: EveUsageSchema.parse({
      ...usage,
      costMicros: Math.max(usage.costMicros, estimate),
    }),
    accounting: {
      ...accounting,
      costSource: "precall_estimate",
      costComplete: true,
    },
  };
}

function addKnownTokens(usage: EveUsage, fact: EveUsageObservation): EveUsage {
  return {
    inputTokens:
      safeAdd(usage.inputTokens, fact.inputTokens ?? 0) ?? usage.inputTokens,
    outputTokens:
      safeAdd(usage.outputTokens, fact.outputTokens ?? 0) ?? usage.outputTokens,
    cacheReadTokens:
      safeAdd(usage.cacheReadTokens, fact.cacheReadTokens ?? 0) ??
      usage.cacheReadTokens,
    cacheWriteTokens:
      safeAdd(usage.cacheWriteTokens, fact.cacheWriteTokens ?? 0) ??
      usage.cacheWriteTokens,
    costMicros: usage.costMicros,
  };
}

function price(
  inputTokens: number,
  outputTokens: number,
  fact: EveUsageObservation,
): number | null {
  const numerator =
    BigInt(inputTokens) * BigInt(fact.pricing.inputMicrosPerMillionTokens) +
    BigInt(outputTokens) * BigInt(fact.pricing.outputMicrosPerMillionTokens);
  const micros = (numerator + 999_999n) / 1_000_000n;
  return micros <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(micros) : null;
}

function costMicros(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    return null;
  const micros = Math.round(value * 1_000_000);
  return Number.isSafeInteger(micros) ? micros : null;
}

function safeCounter(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

function safeAdd(left: number, right: number): number | null {
  const sum = left + right;
  return Number.isSafeInteger(sum) ? sum : null;
}

function countersDidNotOverflow(
  usage: EveUsage,
  fact: EveUsageObservation,
): boolean {
  return (
    safeAdd(usage.inputTokens, fact.inputTokens ?? 0) !== null &&
    safeAdd(usage.outputTokens, fact.outputTokens ?? 0) !== null &&
    safeAdd(usage.cacheReadTokens, fact.cacheReadTokens ?? 0) !== null &&
    safeAdd(usage.cacheWriteTokens, fact.cacheWriteTokens ?? 0) !== null
  );
}

function someToken(fact: EveUsageObservation): boolean {
  return [
    fact.inputTokens,
    fact.outputTokens,
    fact.cacheReadTokens,
    fact.cacheWriteTokens,
  ].some((value) => value !== null);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
