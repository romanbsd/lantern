import { describe, expect, it } from "vitest";
import { citedIds, projectPromptContent } from "../src/marketing-prompt.js";

const observationId = "3e764a1b-2ebc-4284-9003-5fc8f88afa1e";

describe("marketing prompt projection", () => {
  it("reads observation ids cited by a task", () => {
    expect(
      citedIds({
        objective: `Using only observation ${observationId}, write one finding.`,
      }),
    ).toEqual([observationId]);
  });

  it("keeps the market summary and drops the long app list", () => {
    const content = {
      kind: "app_store_market_map",
      keyword: "mushroom growing",
      stats: { resultCount: 200, genre: "Education" },
      topApps: Array.from({ length: 80 }, (_, index) => ({
        name: `app-${String(index)}`,
        blurb: "x".repeat(40),
      })),
    };
    expect(JSON.stringify(content).length).toBeGreaterThan(4_000);

    const projected = projectPromptContent(content);

    expect(projected).toMatchObject({
      kind: "app_store_market_map",
      keyword: "mushroom growing",
      stats: { resultCount: 200 },
      topApps: { omitted: true, itemCount: 80, reason: "prompt_limit" },
    });
    expect(JSON.stringify(projected).length).toBeLessThanOrEqual(4_000);
  });

  it("omits a value that cannot be shrunk under the limit", () => {
    expect(projectPromptContent({ note: "x".repeat(5_000) })).toEqual({
      omitted: true,
      reason: "content_exceeds_prompt_limit",
    });
  });
});
