import { describe, expect, it } from "vitest";
import { collectionStatusDisplay } from "../src/operator-ui/collection-status.js";

describe("collectionStatusDisplay", () => {
  const now = new Date("2026-11-05T12:00:00.000Z");

  it("treats the freshness deadline as expired at equality", () => {
    expect(
      collectionStatusDisplay(
        {
          status: "healthy",
          lastSuccessAt: "2026-11-05T11:00:00.000Z",
          freshUntil: "2026-11-05T12:00:00.000Z",
        },
        now,
      ),
    ).toEqual({ label: "Stale", tone: "warning" });
  });

  it("uses unknown freshness when a healthy receipt has no valid deadline", () => {
    expect(
      collectionStatusDisplay(
        {
          status: "healthy",
          lastSuccessAt: "2026-11-05T11:00:00.000Z",
          freshUntil: null,
        },
        now,
      ),
    ).toEqual({ label: "Unknown freshness", tone: "neutral" });
    expect(
      collectionStatusDisplay(
        {
          status: "healthy",
          lastSuccessAt: "2026-11-05T11:00:00.000Z",
          freshUntil: "not-a-timestamp",
        },
        now,
      ),
    ).toEqual({ label: "Unknown freshness", tone: "neutral" });
    expect(
      collectionStatusDisplay(
        {
          status: "healthy",
          lastSuccessAt: null,
          freshUntil: "2026-11-06T12:00:00.000Z",
        },
        now,
      ),
    ).toEqual({ label: "Unknown freshness", tone: "neutral" });
    expect(
      collectionStatusDisplay(
        {
          status: "healthy",
          lastSuccessAt: "not-a-timestamp",
          freshUntil: "2026-11-06T12:00:00.000Z",
        },
        now,
      ),
    ).toEqual({ label: "Unknown freshness", tone: "neutral" });
  });

  it("does not present contradictory future receipts as fresh", () => {
    for (const times of [
      {
        lastSuccessAt: "2026-11-06T11:00:00Z",
        freshUntil: "2026-11-07T12:00:00Z",
      },
      {
        lastSuccessAt: "2026-11-05T11:00:00Z",
        freshUntil: "2026-11-05T10:00:00Z",
      },
    ])
      expect(
        collectionStatusDisplay({ status: "healthy", ...times }, now),
      ).toEqual({ label: "Unknown freshness", tone: "neutral" });
  });
  it("preserves failed, never, and stale status precedence", () => {
    expect(
      collectionStatusDisplay(
        {
          status: "failed",
          lastSuccessAt: null,
          freshUntil: "2026-11-06T12:00:00.000Z",
        },
        now,
      ),
    ).toEqual({ label: "Failed", tone: "error" });
    expect(
      collectionStatusDisplay(
        { status: "never", lastSuccessAt: null, freshUntil: null },
        now,
      ),
    ).toEqual({ label: "Never collected", tone: "neutral" });
    expect(
      collectionStatusDisplay(
        {
          status: "stale",
          lastSuccessAt: null,
          freshUntil: "2026-11-06T12:00:00.000Z",
        },
        now,
      ),
    ).toEqual({ label: "Stale", tone: "warning" });
  });
});
