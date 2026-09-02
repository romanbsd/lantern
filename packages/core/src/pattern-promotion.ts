import {
  SharedPatternSchema,
  type ExperimentId,
  type ApplicationId,
  type SharedPattern,
  type SharedPatternId,
} from "@lantern/contracts";

export class PatternPromotionError extends Error {
  override readonly name = "PatternPromotionError";
}

const identifierPatterns: readonly RegExp[] = [
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i,
  /https?:\/\//i,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b(?:api[_-]?key|password|secret|token|credential)s?\b/i,
];

export function promoteSharedPattern(input: {
  id: SharedPatternId;
  sourceApplicationId: ApplicationId;
  sourceExperimentIds: readonly ExperimentId[];
  category: SharedPattern["category"];
  abstractStatement: string;
  confidence: number;
  minimumSampleMet: boolean;
  lastValidatedAt: string;
  expiresAt: string;
  prohibitedProductTerms: readonly string[];
}): SharedPattern {
  if (!input.minimumSampleMet)
    throw new PatternPromotionError(
      "Minimum sample must be met before promotion",
    );
  if (input.sourceExperimentIds.length < 1)
    throw new PatternPromotionError(
      "At least one source experiment is required",
    );
  if (
    identifierPatterns.some((pattern) => pattern.test(input.abstractStatement))
  ) {
    throw new PatternPromotionError(
      "Shared pattern contains an identifier, URL, or credential term",
    );
  }
  const statement = input.abstractStatement.toLocaleLowerCase("en-US");
  for (const term of input.prohibitedProductTerms) {
    const normalized = term.trim().toLocaleLowerCase("en-US");
    if (normalized && statement.includes(normalized)) {
      throw new PatternPromotionError(
        `Shared pattern contains prohibited product term: ${term}`,
      );
    }
  }

  return SharedPatternSchema.parse({
    id: input.id,
    sourceApplicationId: input.sourceApplicationId,
    sourceExperimentIds: [...input.sourceExperimentIds],
    category: input.category,
    statement: input.abstractStatement,
    confidence: input.confidence,
    minimumSampleMet: true,
    lastValidatedAt: input.lastValidatedAt,
    expiresAt: input.expiresAt,
    prohibitedFieldsRemoved: true,
  });
}
