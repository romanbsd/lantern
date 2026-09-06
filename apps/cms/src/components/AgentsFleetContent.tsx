"use client";

import { useCallback, useEffect, useState } from "react";
import type { EveFleetListResponse } from "@lantern/contracts";
import { EveFleetAgentKeySchema } from "@lantern/contracts";
import {
  AgentCommandStatusLine,
  fetchLanternAgentsJson,
  healthClass,
  onOffClass,
  processStateClass,
  useAgentCommand,
} from "../agent-fleet-ui";

type FetchState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "loaded"; data: EveFleetListResponse };

function AgentCommandControls({ agentKey }: { agentKey: string }) {
  const { status, run } = useAgentCommand();

  async function runCommand(
    type:
      "agent.runtime.start" | "agent.runtime.stop" | "agent.runtime.restart",
  ) {
    await run({ type, key: EveFleetAgentKeySchema.parse(agentKey) });
  }

  return (
    <div>
      <div className="dashboard-snapshot__button-row">
        <button
          type="button"
          className="dashboard-snapshot__button"
          data-command={`agent-start-${agentKey}`}
          disabled={status.kind === "loading"}
          onClick={() => void runCommand("agent.runtime.start")}
        >
          Start
        </button>
        <button
          type="button"
          className="dashboard-snapshot__button"
          data-command={`agent-stop-${agentKey}`}
          disabled={status.kind === "loading"}
          onClick={() => void runCommand("agent.runtime.stop")}
        >
          Stop
        </button>
        <button
          type="button"
          className="dashboard-snapshot__button"
          data-command={`agent-restart-${agentKey}`}
          disabled={status.kind === "loading"}
          onClick={() => void runCommand("agent.runtime.restart")}
        >
          Restart
        </button>
        <a
          href={`/admin/agents/${agentKey}`}
          className="dashboard-snapshot__button"
        >
          Details →
        </a>
      </div>
      <AgentCommandStatusLine status={status} />
    </div>
  );
}

export function AgentsFleetContent() {
  const [fetchState, setFetchState] = useState<FetchState>({
    kind: "loading",
  });

  const load = useCallback(() => {
    setFetchState({ kind: "loading" });
    void fetchLanternAgentsJson<EveFleetListResponse>(
      "/payload-api/lantern/agents",
    )
      .then((data) => {
        setFetchState({ kind: "loaded", data });
      })
      .catch((error: unknown) => {
        setFetchState({
          kind: "error",
          message:
            error instanceof Error ? error.message : "Failed to load agents",
        });
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (fetchState.kind === "loading") {
    return (
      <div className="dashboard-snapshot">
        <p role="status">Loading agent fleet…</p>
      </div>
    );
  }

  if (fetchState.kind === "error") {
    return (
      <div className="dashboard-snapshot">
        <p role="alert" className="dashboard-snapshot__status">
          {fetchState.message}
        </p>
        <button
          type="button"
          className="dashboard-snapshot__button"
          onClick={load}
        >
          Retry
        </button>
      </div>
    );
  }

  const { data } = fetchState;

  return (
    <main className="dashboard-snapshot">
      <header className="dashboard-snapshot__header">
        <h1>Agent fleet</h1>
        <p>Snapshot generated at {new Date(data.generatedAt).toISOString()}</p>
      </header>

      <section
        aria-labelledby="fleet-summary"
        className="dashboard-snapshot__card"
      >
        <h2 id="fleet-summary">Fleet summary</h2>
        <dl className="dashboard-snapshot__stats">
          <div>
            <dt>Total agents</dt>
            <dd>{data.summary.agents}</dd>
          </div>
          <div>
            <dt>Enabled</dt>
            <dd>{data.summary.enabled}</dd>
          </div>
          <div>
            <dt>Running</dt>
            <dd>{data.summary.running}</dd>
          </div>
          <div>
            <dt>Unhealthy</dt>
            <dd>{data.summary.unhealthy}</dd>
          </div>
          <div>
            <dt>Drift</dt>
            <dd>{data.summary.drift}</dd>
          </div>
          <div>
            <dt>Supervisor</dt>
            <dd className={onOffClass(data.summary.supervisorReachable)}>
              {data.summary.supervisorReachable ? "Reachable" : "Unreachable"}
            </dd>
          </div>
        </dl>
        <div className="dashboard-snapshot__button-row">
          <ReconcileControl />
        </div>
      </section>

      <section
        aria-labelledby="fleet-agents"
        className="dashboard-snapshot__card"
      >
        <h2 id="fleet-agents">Registered agents</h2>
        {data.agents.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No agents registered.
          </p>
        ) : (
          <div className="dashboard-snapshot__table-wrap">
            <table className="dashboard-snapshot__applications">
              <thead>
                <tr>
                  <th scope="col">Key</th>
                  <th scope="col">Name</th>
                  <th scope="col">Enabled</th>
                  <th scope="col">Process</th>
                  <th scope="col">Health</th>
                  <th scope="col">Revision (applied / desired)</th>
                  <th scope="col">Drift</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.agents.map((agent) => (
                  <tr key={agent.key}>
                    <th scope="row">
                      <code>{agent.key}</code>
                    </th>
                    <td>{agent.name}</td>
                    <td>
                      <span className={onOffClass(agent.enabled)}>
                        {agent.enabled ? "Enabled" : "Disabled"}
                      </span>
                    </td>
                    <td>
                      <span
                        className={processStateClass(
                          agent.runtime?.processState ?? "unknown",
                        )}
                      >
                        {agent.runtime?.processState ?? "unknown"}
                      </span>
                    </td>
                    <td>
                      <span
                        className={healthClass(
                          agent.runtime?.health ?? "unknown",
                        )}
                      >
                        {agent.runtime?.health ?? "unknown"}
                      </span>
                    </td>
                    <td>
                      {agent.appliedRevision ?? "—"} / {agent.desiredRevision}
                    </td>
                    <td>
                      <span className={onOffClass(!agent.drift)}>
                        {agent.drift ? "Drift detected" : "OK"}
                      </span>
                    </td>
                    <td>
                      <AgentCommandControls agentKey={agent.key} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}

function ReconcileControl() {
  const { status, run } = useAgentCommand();

  return (
    <>
      <button
        type="button"
        className="dashboard-snapshot__button"
        data-command="agent-reconcile"
        disabled={status.kind === "loading"}
        onClick={() =>
          void run({ type: "agent.reconcile" }, "Reconcile triggered.")
        }
      >
        Reconcile fleet
      </button>
      <AgentCommandStatusLine status={status} />
    </>
  );
}
