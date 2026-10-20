import type { Sql } from "postgres";
import {
  customerVoiceEvidenceSourcePrefix,
  ownedReviewRatingObservationKind,
  ownedReviewRatingObservationSource,
  socialListeningEvidenceSourcePrefix,
} from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  MODEL_EVIDENCE_BATCH_LIMIT,
  PostgresEvidenceStore,
} from "../src/evidence-store.js";

type SqlFragment = PromiseLike<never[]> & {
  text: string;
  values: unknown[];
};

function lazySql(
  execute: (text: string, values: unknown[]) => Promise<never[]>,
): Sql {
  const query = (strings: TemplateStringsArray, ...raw: unknown[]) => {
    let text = strings[0] ?? "";
    const values: unknown[] = [];
    raw.forEach((value, index) => {
      const nested = value as Partial<SqlFragment> | null;
      if (
        nested &&
        typeof nested.text === "string" &&
        Array.isArray(nested.values) &&
        typeof nested.then === "function"
      ) {
        text += nested.text;
        values.push(...nested.values);
      } else values.push(value);
      text += strings[index + 1] ?? "";
    });
    const fragment: SqlFragment = {
      text,
      values,
      then: (resolve, reject) =>
        Promise.resolve()
          .then(() => execute(text, values))
          .then(resolve, reject),
    };
    return fragment;
  };
  return query as unknown as Sql;
}

describe("canonical evidence hydration bound", () => {
  it("keeps the existing 200-ID boundary, deduplicating before it truncates", async () => {
    const executions: Array<{ text: string; values: unknown[] }> = [];
    const execute = vi.fn(async (text: string, values: unknown[]) => {
      executions.push({ text, values });
      return [] as never[];
    });
    const store = new PostgresEvidenceStore(lazySql(execute));
    const ids = Array.from(
      { length: 201 },
      (_, index) =>
        `${index.toString(16).padStart(8, "0")}-1111-4111-8111-111111111111`,
    );
    const applicationId = "11111111-1111-4111-8111-111111111111";
    await expect(
      store.getManyForModel(applicationId, [ids[0]!, ...ids]),
    ).resolves.toEqual([]);
    expect(MODEL_EVIDENCE_BATCH_LIMIT).toBe(200);
    expect(execute).toHaveBeenCalledOnce();
    expect(executions[0]?.values).toEqual([
      applicationId,
      ids.slice(0, 200),
      customerVoiceEvidenceSourcePrefix,
      socialListeningEvidenceSourcePrefix,
      ownedReviewRatingObservationSource,
      ownedReviewRatingObservationKind,
      ids.slice(0, 200),
    ]);
  });
  it("does not issue a database query for an empty selection", async () => {
    const execute = vi.fn(async () => [] as never[]);
    await expect(
      new PostgresEvidenceStore(lazySql(execute)).getManyForModel(
        "11111111-1111-4111-8111-111111111111",
        [],
      ),
    ).resolves.toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });
});
