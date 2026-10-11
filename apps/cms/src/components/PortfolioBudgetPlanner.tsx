"use client";

import { useMemo, useState } from "react";
import type { PortfolioHome } from "@lantern/db";
import {
  PortfolioBudgetPlanningInputSchema,
  PORTFOLIO_PLANNING_MAX_APPLICATIONS,
  PORTFOLIO_PLANNING_MAX_PRIORITY,
  type PortfolioBudgetPlanningPreview,
} from "@lantern/contracts/portfolio-budget-planning";
import { previewPortfolioBudget } from "@lantern/core/portfolio-budget-planning";
import { formatMicrosAsUsd } from "../operator-ui/money";

export function PortfolioBudgetPlanner({
  snapshotAt,
  applications,
}: {
  snapshotAt: string;
  applications: PortfolioHome["charts"]["spendByApplication"];
}) {
  const [pot, setPot] = useState("0");
  const [priorities, setPriorities] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{
    snapshotKey: string;
    result: PortfolioBudgetPlanningPreview;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const snapshotKey = useMemo(
    () =>
      JSON.stringify([
        snapshotAt,
        applications.map((app) => [
          app.applicationId,
          app.remainingMicros,
          app.name,
        ]),
      ]),
    [snapshotAt, applications],
  );
  const visiblePreview =
    preview?.snapshotKey === snapshotKey ? preview.result : null;
  const supported =
    applications.length > 0 &&
    applications.length <= PORTFOLIO_PLANNING_MAX_APPLICATIONS;
  return (
    <section
      aria-labelledby="portfolio-budget-planning-heading"
      className="rounded-xl border bg-white p-4 space-y-4"
    >
      <h2
        id="portfolio-budget-planning-heading"
        className="text-xl font-semibold"
      >
        Portfolio budget planning
      </h2>
      <p className="text-sm">
        Hypothetical split of a planning pot, bounded by displayed per-app
        headroom after spend and reservations. This snapshot is not a live funds
        quote or a portfolio-wide spend limit. No ceilings, reservations,
        approvals, or action permissions change. Refresh the page for new data;
        real execution must recheck all ledger limits and policies.
      </p>
      <p className="text-xs">Snapshot: {snapshotAt}</p>
      {!supported ? (
        <p role="status">
          A preview requires between 1 and {PORTFOLIO_PLANNING_MAX_APPLICATIONS}{" "}
          listed applications; nothing is truncated or allocated.
        </p>
      ) : null}
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          setPreview(null);
          const match = /^(0|[1-9]\d{0,12})(?:\.(\d{1,6}))?$/.exec(pot);
          if (match?.[1] === undefined) {
            setError(
              "Enter a nonnegative USD amount with at most six decimal places.",
            );
            return;
          }
          const micros =
            BigInt(match[1]) * 1_000_000n +
            BigInt((match[2] ?? "").padEnd(6, "0"));
          const parsed = PortfolioBudgetPlanningInputSchema.safeParse({
            snapshotAt,
            planningBudgetMicros: micros.toString(),
            applications: applications.map((app) => ({
              applicationId: app.applicationId,
              displayedHeadroomMicros: app.remainingMicros,
              priority: /^\d{1,5}$/.test(priorities[app.applicationId] ?? "1")
                ? Number(priorities[app.applicationId] ?? "1")
                : -1,
            })),
          });
          if (!parsed.success || !supported) {
            setError(
              `Invalid snapshot, amount, or priority. Priorities must be integers from 0 to ${String(PORTFOLIO_PLANNING_MAX_PRIORITY)}; zero excludes an app.`,
            );
            return;
          }
          setError(null);
          setPreview({
            snapshotKey,
            result: previewPortfolioBudget(parsed.data),
          });
        }}
      >
        <label className="block">
          Planning pot (USD)
          <input
            aria-label="Planning pot (USD)"
            className="ml-2 border rounded p-1"
            value={pot}
            onChange={(event) => {
              setPot(event.target.value);
              setPreview(null);
              setError(null);
            }}
          />
        </label>
        {applications.map((app) => (
          <label key={app.applicationId} className="block text-sm">
            {app.name}: {formatMicrosAsUsd(app.remainingMicros)} displayed
            headroom
            <input
              aria-label={`Priority for ${app.name}`}
              type="number"
              min="0"
              max={PORTFOLIO_PLANNING_MAX_PRIORITY}
              step="1"
              className="ml-2 border rounded p-1"
              value={priorities[app.applicationId] ?? "1"}
              onChange={(event) => {
                setPriorities({
                  ...priorities,
                  [app.applicationId]: event.target.value,
                });
                setPreview(null);
                setError(null);
              }}
            />
          </label>
        ))}
        <button
          type="submit"
          disabled={!supported}
          className="rounded bg-lantern-moss px-3 py-2 text-white disabled:opacity-50"
        >
          Preview split
        </button>
      </form>
      {error ? <p role="alert">{error}</p> : null}
      {visiblePreview ? (
        <div role="status" className="space-y-2">
          <p>
            Planning only — {formatMicrosAsUsd(visiblePreview.allocatedMicros)}{" "}
            allocated; {formatMicrosAsUsd(visiblePreview.unallocatedMicros)}{" "}
            unallocated.
          </p>
          <ul>
            {visiblePreview.allocations.map((row) => (
              <li key={row.applicationId}>
                {applications.find(
                  (app) =>
                    app.applicationId.toLowerCase() === row.applicationId,
                )?.name ?? row.applicationId}
                : {formatMicrosAsUsd(row.allocationMicros)} (
                {row.reason.replaceAll("_", " ")})
              </li>
            ))}
          </ul>
          <p>No funds reserved; no dispatch permission granted.</p>
        </div>
      ) : null}
    </section>
  );
}
