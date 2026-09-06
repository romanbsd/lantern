"use client";

import { useEffect, useState } from "react";
import type { EveFleetListResponse, EveFleetSummary } from "@lantern/contracts";
import { fetchLanternAgentsJson, onOffClass } from "../agent-fleet-ui";

type FetchState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "loaded"; summary: EveFleetSummary; generatedAt: string };

export function AgentFleetCard() {
  const [state, setState] = useState<FetchState>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    void fetchLanternAgentsJson<EveFleetListResponse>(
      "/payload-api/lantern/agents",
      { signal: controller.signal },
    )
      .then((body) => {
        setState({
          kind: "loaded",
          summary: body.summary,
          generatedAt: body.generatedAt,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setState({ kind: "error" });
        }
      });
    return () => controller.abort();
  }, []);

  if (state.kind === "loading") {
    return (
      <section
        aria-labelledby="fleet-card-heading"
        className="dashboard-snapshot__card"
      >
        <h2 id="fleet-card-heading">Agent fleet</h2>
        <p role="status" className="dashboard-snapshot__muted">
          Loading…
        </p>
      </section>
    );
  }

  if (state.kind === "error") {
    return (
      <section
        aria-labelledby="fleet-card-heading"
        className="dashboard-snapshot__card"
      >
        <h2 id="fleet-card-heading">Agent fleet</h2>
        <p className="dashboard-snapshot__muted">
          Fleet data unavailable. <a href="/admin/agents">View fleet →</a>
        </p>
      </section>
    );
  }

  const { summary } = state;

  return (
    <section
      aria-labelledby="fleet-card-heading"
      className="dashboard-snapshot__card"
    >
      <h2 id="fleet-card-heading">Agent fleet</h2>
      <dl className="dashboard-snapshot__stats">
        <div>
          <dt>Enabled / total</dt>
          <dd>
            {summary.enabled} / {summary.agents}
          </dd>
        </div>
        <div>
          <dt>Running</dt>
          <dd>{summary.running}</dd>
        </div>
        <div>
          <dt>Unhealthy</dt>
          <dd
            className={
              summary.unhealthy > 0
                ? "dashboard-snapshot__state off"
                : undefined
            }
          >
            {summary.unhealthy}
          </dd>
        </div>
        <div>
          <dt>Drift</dt>
          <dd
            className={
              summary.drift > 0 ? "dashboard-snapshot__state off" : undefined
            }
          >
            {summary.drift}
          </dd>
        </div>
        <div>
          <dt>Supervisor</dt>
          <dd className={onOffClass(summary.supervisorReachable)}>
            {summary.supervisorReachable ? "Reachable" : "Unreachable"}
          </dd>
        </div>
      </dl>
      <p>
        <a href="/admin/agents">View agent fleet →</a>
      </p>
    </section>
  );
}
