import { createHash } from "node:crypto";
import type { ApplicationExecutionState } from "./application-execution-state.js";

const UUID_PATTERN =
  /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi;

const PROMPT_CONTENT_LIMIT = 4_000;
const MARKETING_PRODUCT_CONTEXT_LIMIT_BYTES = 8_000;

export type MarketingProductContext = {
  source: "current_application_configuration";
  classification: "operator_configured_product_context_not_observed_evidence";
  applicationId: string;
  companyId: string;
  productSummary: string;
  locale?: string;
  locales?: ApplicationExecutionState["configuration"]["locales"];
  platforms: ApplicationExecutionState["configuration"]["platforms"];
  publicHost?: string | null;
  packageIdentifiers: ApplicationExecutionState["configuration"]["packageIdentifiers"];
  stores: ApplicationExecutionState["configuration"]["stores"];
  lifecycleStage: ApplicationExecutionState["configuration"]["lifecycleStage"];
  goals: ApplicationExecutionState["configuration"]["goals"];
  contentPolicy: ApplicationExecutionState["configuration"]["contentPolicy"];
  contentReviewPolicy: ApplicationExecutionState["configuration"]["contentReviewPolicy"];
};

export function prepareMarketingProductContext(
  state: ApplicationExecutionState,
  expected: { applicationId: string; companyId: string },
): { context: MarketingProductContext; sha256: string } {
  if (
    state.id !== expected.applicationId ||
    state.companyId !== expected.companyId
  ) {
    throw new Error("Marketing product context scope mismatch");
  }
  const configuration = state.configuration;
  const context: MarketingProductContext = {
    source: "current_application_configuration",
    classification: "operator_configured_product_context_not_observed_evidence",
    applicationId: state.id,
    companyId: state.companyId,
    productSummary: configuration.productSummary,
    locale: configuration.locale,
    locales: configuration.locales,
    platforms: configuration.platforms,
    publicHost: configuration.publicHost,
    packageIdentifiers: configuration.packageIdentifiers,
    stores: configuration.stores,
    lifecycleStage: configuration.lifecycleStage,
    goals: configuration.goals,
    contentPolicy: configuration.contentPolicy,
    contentReviewPolicy: configuration.contentReviewPolicy,
  };
  if (
    Buffer.byteLength(JSON.stringify(context), "utf8") >
    MARKETING_PRODUCT_CONTEXT_LIMIT_BYTES
  ) {
    throw new Error(
      "Marketing product context exceeds the prompt boundary limit",
    );
  }
  return {
    context,
    sha256: createHash("sha256").update(JSON.stringify(context)).digest("hex"),
  };
}

export function citedIds(input: unknown): readonly string[] {
  const matches = JSON.stringify(input).match(UUID_PATTERN) ?? [];
  return [...new Set(matches.map((match) => match.toLowerCase()))].slice(0, 20);
}

/** Keep a model-sized projection. Large arrays are replaced before the whole value is dropped. */
export function projectPromptContent(
  content: unknown,
  limit = PROMPT_CONTENT_LIMIT,
): unknown {
  if (jsonLength(content) <= limit) return content;
  let current = content;
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const target = largestArray(current);
    if (!target) break;
    current = replaceAt(current, target.path, {
      omitted: true,
      itemCount: target.itemCount,
      reason: "prompt_limit",
    });
    if (jsonLength(current) <= limit) return current;
  }
  return { omitted: true, reason: "content_exceeds_prompt_limit" };
}

function jsonLength(value: unknown): number {
  return JSON.stringify(value).length;
}

function largestArray(value: unknown): {
  path: readonly (string | number)[];
  size: number;
  itemCount: number;
} | null {
  let best: {
    path: readonly (string | number)[];
    size: number;
    itemCount: number;
  } | null = null;
  const visit = (current: unknown, path: readonly (string | number)[]) => {
    if (Array.isArray(current)) {
      const size = jsonLength(current);
      if (!best || size > best.size) {
        best = { path, size, itemCount: current.length };
      }
      current.forEach((item, index) => visit(item, [...path, index]));
      return;
    }
    if (!current || typeof current !== "object") return;
    for (const [key, child] of Object.entries(current)) {
      visit(child, [...path, key]);
    }
  };
  visit(value, []);
  return best;
}

function replaceAt(
  value: unknown,
  path: readonly (string | number)[],
  replacement: unknown,
): unknown {
  if (path.length === 0) return replacement;
  const [head, ...rest] = path;
  if (Array.isArray(value) && typeof head === "number") {
    const copy = value.slice();
    copy[head] = replaceAt(value[head], rest, replacement);
    return copy;
  }
  if (value && typeof value === "object" && typeof head === "string") {
    const record = value as Record<string, unknown>;
    return {
      ...record,
      [head]: replaceAt(record[head], rest, replacement),
    };
  }
  return value;
}
