import { describe, expect, it } from "vitest";
import { previewPortfolioBudget } from "../src/portfolio-budget-planning.js";

const ids = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
];
const snapshotAt = "2026-10-12T00:00:00.000Z";
const input = (
  budget: string,
  caps: string[],
  priorities = caps.map(() => 1),
) => ({
  snapshotAt,
  planningBudgetMicros: budget,
  applications: caps.map((cap, i) => ({
    applicationId: ids[i],
    displayedHeadroomMicros: cap,
    priority: priorities[i],
  })),
});

describe("portfolio planning (no budget authority)", () => {
  it("labels a displayed boundary reached by remainder rounding", () => {
    const result = previewPortfolioBudget(input("9", ["5", "10"]));
    expect(result.allocations.map((row) => row.allocationMicros)).toEqual([
      "5",
      "4",
    ]);
    expect(result.allocations.map((row) => row.reason)).toEqual([
      "capped_by_displayed_headroom",
      "weighted_share",
    ]);
  });
  it.each([
    ["7", ["10", "10"], [2, 1], ["5", "2"], "0"],
    ["9", ["2", "20"], [1, 1], ["2", "7"], "0"],
    ["11", ["1", "2", "100"], [10, 5, 1], ["1", "2", "8"], "0"],
    ["20", ["2", "3"], [1, 1], ["2", "3"], "15"],
    ["20", ["100", "5"], [0, 1], ["0", "5"], "15"],
    ["4", ["10", "10", "10"], [3, 1, 2], ["2", "1", "1"], "0"],
    ["0", ["10", "0"], [1, 1], ["0", "0"], "0"],
    ["5", [], [], [], "5"],
    ["5", ["0", "9"], [1, 0], ["0", "0"], "5"],
  ])(
    "reconciles pot %s with independent expected shares",
    (pot, caps, weights, expected, unused) => {
      const result = previewPortfolioBudget(input(pot, caps, weights));
      expect(result.allocations.map((row) => row.allocationMicros)).toEqual(
        expected,
      );
      expect(result.unallocatedMicros).toBe(unused);
      expect(result.allocatedMicros).toBe(
        (BigInt(pot) - BigInt(unused)).toString(),
      );
      expect(result.budgetMutationPermissionGranted).toBe(false);
      expect(result.dispatchPermissionGranted).toBe(false);
      expect(result.snapshotAt).toBe(snapshotAt);
    },
  );
  it("preserves exact integers above Number.MAX_SAFE_INTEGER", () => {
    const max = "9223372036854775807";
    expect(
      previewPortfolioBudget(input(max, [max, max])).allocations.map(
        (row) => row.allocationMicros,
      ),
    ).toEqual(["4611686018427387904", "4611686018427387903"]);
  });
  it("uses canonical app identity for ties, independent of input order, without mutating input", () => {
    const request = input("5", ["9", "9", "9"]);
    const before = structuredClone(request);
    const expected = previewPortfolioBudget(request);
    expect(
      previewPortfolioBudget({
        ...request,
        applications: [...request.applications].reverse(),
      }),
    ).toEqual(expected);
    expect(expected.allocations.map((row) => row.allocationMicros)).toEqual([
      "2",
      "2",
      "1",
    ]);
    expect(request).toEqual(before);
  });
  it("canonicalizes UUID case without mixing application allocations", () => {
    const result = previewPortfolioBudget({
      ...input("1", ["9"]),
      applications: [
        {
          applicationId: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
          displayedHeadroomMicros: "9",
          priority: 1,
        },
      ],
    });
    expect(result.allocations[0]?.applicationId).toBe(
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );
  });
  it.each([-1, 0.5, 10_001, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses invalid priority %s",
    (priority) => {
      expect(() =>
        previewPortfolioBudget(input("1", ["9"], [priority])),
      ).toThrow();
    },
  );
  it.each(["-1", "1.2", "1e3", "", "9223372036854775808", "0".repeat(1000)])(
    "refuses malformed or unbounded amounts %s",
    (amount) => {
      expect(() => previewPortfolioBudget(input(amount, ["9"]))).toThrow();
      expect(() => previewPortfolioBudget(input("1", [amount]))).toThrow();
    },
  );
  it("refuses duplicate and missing scopes instead of merging private app rows", () => {
    const request = input("1", ["9"]);
    expect(() =>
      previewPortfolioBudget({
        ...request,
        applications: [...request.applications, ...request.applications],
      }),
    ).toThrow(/Duplicate/);
    expect(() =>
      previewPortfolioBudget({
        ...request,
        applications: [{ displayedHeadroomMicros: "9", priority: 1 }],
      }),
    ).toThrow();
    expect(() =>
      previewPortfolioBudget({
        ...request,
        applications: Array.from(
          { length: 101 },
          () => request.applications[0],
        ),
      }),
    ).toThrow();
  });
  it("refuses untrusted grants and invalid snapshots", () => {
    expect(() =>
      previewPortfolioBudget({
        ...input("1", ["9"]),
        dispatchPermissionGranted: true,
      }),
    ).toThrow();
    expect(() =>
      previewPortfolioBudget({ ...input("1", ["9"]), snapshotAt: "tomorrow" }),
    ).toThrow();
  });
  it("conserves a seeded grid of pots/caps/weights and leaves only infeasible amounts unallocated", () => {
    let seed = 41;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let i = 0; i < 1000; i++) {
      const caps = ids.map(() => String(next() % 40));
      const weights = ids.map(() => next() % 5);
      const budget = String(next() % 200);
      const request = input(budget, caps, weights);
      const result = previewPortfolioBudget(request);
      const capacity = caps.reduce(
        (sum, cap, index) => sum + (weights[index]! > 0 ? BigInt(cap) : 0n),
        0n,
      );
      const feasible = BigInt(budget) < capacity ? BigInt(budget) : capacity;
      expect(BigInt(result.allocatedMicros)).toBe(feasible);
      expect(
        result.allocations.reduce(
          (sum, row) => sum + BigInt(row.allocationMicros),
          0n,
        ),
      ).toBe(feasible);
      for (const row of result.allocations) {
        expect(BigInt(row.allocationMicros)).toBeLessThanOrEqual(
          BigInt(row.displayedHeadroomMicros),
        );
        if (row.priority === 0) expect(row.allocationMicros).toBe("0");
      }
      expect(
        previewPortfolioBudget({
          ...request,
          applications: [...request.applications].reverse(),
        }),
      ).toEqual(result);
    }
  });
});
