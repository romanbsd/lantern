import type { MemoryRecallIntent, RecalledMemory } from "./types.js";

export const MAX_MEMORY_CONTEXT_CHARS = 12_000;

export type BoundedRecalledMemory = {
  id: string;
  memoryClass: RecalledMemory["memoryClass"];
  content: string;
  confidence: number;
  evidenceIds: readonly string[];
  recall?: {
    score: number;
    intent: MemoryRecallIntent;
    matchedVia: NonNullable<RecalledMemory["recall"]>["matchedVia"];
  };
};

export function boundedRecalledMemory(
  records: readonly RecalledMemory[],
): readonly BoundedRecalledMemory[] {
  let remaining = MAX_MEMORY_CONTEXT_CHARS;
  return records.flatMap((record) => {
    if (remaining <= 0) return [];
    const content = record.content.slice(0, remaining);
    remaining -= content.length;
    return [
      {
        id: record.id,
        memoryClass: record.memoryClass,
        content,
        confidence: record.confidence,
        evidenceIds: record.evidenceIds,
        ...(record.recall
          ? {
              recall: {
                score: record.recall.score,
                intent: record.recall.intent,
                matchedVia: record.recall.matchedVia,
              },
            }
          : {}),
      },
    ];
  });
}
