"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { usePathname } from "next/navigation";
import type {
  EveFleetAgentSnapshot,
  EveFleetAgentPatch,
  EveFleetRuntimeStatus,
} from "@lantern/contracts";
import {
  EveFleetAgentKeySchema,
  EveFleetAgentPatchSchema,
} from "@lantern/contracts";
import {
  AgentCommandStatusLine,
  fetchLanternAgentsJson,
  onOffClass,
  useAgentCommand,
} from "../agent-fleet-ui";

type Tab = "overview" | "sessions" | "logs" | "configuration";

type FetchState<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "loaded"; data: T };

function extractAgentKey(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

function formLabel(label: string, htmlFor: string) {
  return (
    <label htmlFor={htmlFor} className="dashboard-snapshot__label">
      {label}
    </label>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Overview tab
// ──────────────────────────────────────────────────────────────────────────────

function OverviewTab({
  agent,
  agentKey,
  onCommandDone,
}: {
  agent: EveFleetAgentSnapshot;
  agentKey: string;
  onCommandDone: () => void;
}) {
  const { status: cmdStatus, run } = useAgentCommand();
  const [runtimeStatus, setRuntimeStatus] = useState<
    FetchState<EveFleetRuntimeStatus>
  >({
    kind: "loading",
  });

  useEffect(() => {
    void fetchLanternAgentsJson<{ status: EveFleetRuntimeStatus }>(
      `/payload-api/lantern/agents/${agentKey}/runtime/status`,
    )
      .then((body) => setRuntimeStatus({ kind: "loaded", data: body.status }))
      .catch((error: unknown) =>
        setRuntimeStatus({
          kind: "error",
          message:
            error instanceof Error ? error.message : "Failed to load status",
        }),
      );
  }, [agentKey]);

  async function runCommand(
    type:
      | "agent.enable"
      | "agent.disable"
      | "agent.runtime.start"
      | "agent.runtime.stop"
      | "agent.runtime.restart",
  ) {
    const ok = await run({
      type,
      key: EveFleetAgentKeySchema.parse(agentKey),
    });
    if (ok) onCommandDone();
  }

  return (
    <section aria-label="Agent overview" className="dashboard-snapshot__card">
      <h2>Overview — {agent.name}</h2>

      <dl className="dashboard-snapshot__stats">
        <div>
          <dt>Key</dt>
          <dd>
            <code>{agent.key}</code>
          </dd>
        </div>
        <div>
          <dt>Enabled</dt>
          <dd>{agent.enabled ? "Yes" : "No"}</dd>
        </div>
        <div>
          <dt>Worker path</dt>
          <dd>
            <code>{agent.workerPath}</code>
          </dd>
        </div>
        <div>
          <dt>Port</dt>
          <dd>{agent.port}</dd>
        </div>
        <div>
          <dt>Runtime profile</dt>
          <dd>{agent.runtimeProfile ?? "—"}</dd>
        </div>
        <div>
          <dt>XMPP</dt>
          <dd>
            {agent.xmppEnabled
              ? `Enabled — ${agent.xmppJid ?? "no JID"}`
              : "Disabled"}
          </dd>
        </div>
        <div>
          <dt>Revision (applied / desired)</dt>
          <dd>
            {agent.appliedRevision ?? "—"} / {agent.desiredRevision}
          </dd>
        </div>
        <div>
          <dt>Drift</dt>
          <dd>{agent.drift ? "Drift detected" : "OK"}</dd>
        </div>
        <div>
          <dt>Last reconcile</dt>
          <dd>
            {agent.lastReconcileAt
              ? new Date(agent.lastReconcileAt).toISOString()
              : "Never"}
          </dd>
        </div>
        {agent.lastReconcileStatus ? (
          <div>
            <dt>Reconcile status</dt>
            <dd>{agent.lastReconcileStatus}</dd>
          </div>
        ) : null}
        {agent.lastReconcileError ? (
          <div>
            <dt>Reconcile error</dt>
            <dd className="dashboard-snapshot__muted">
              {agent.lastReconcileError}
            </dd>
          </div>
        ) : null}
      </dl>

      <h3>Live runtime status</h3>
      {runtimeStatus.kind === "loading" ? (
        <p role="status">Loading…</p>
      ) : runtimeStatus.kind === "error" ? (
        <p className="dashboard-snapshot__muted">{runtimeStatus.message}</p>
      ) : (
        <dl className="dashboard-snapshot__stats">
          <div>
            <dt>Process state</dt>
            <dd>{runtimeStatus.data.processState}</dd>
          </div>
          <div>
            <dt>Health</dt>
            <dd>{runtimeStatus.data.health}</dd>
          </div>
          {runtimeStatus.data.healthLatencyMs !== null ? (
            <div>
              <dt>Health latency</dt>
              <dd>{runtimeStatus.data.healthLatencyMs} ms</dd>
            </div>
          ) : null}
          <div>
            <dt>Supervisor reachable</dt>
            <dd>{runtimeStatus.data.supervisorReachable ? "Yes" : "No"}</dd>
          </div>
          {runtimeStatus.data.lastExitCode !== null ? (
            <div>
              <dt>Last exit code</dt>
              <dd>{runtimeStatus.data.lastExitCode}</dd>
            </div>
          ) : null}
          {runtimeStatus.data.supervisorError ? (
            <div>
              <dt>Supervisor error</dt>
              <dd className="dashboard-snapshot__muted">
                {runtimeStatus.data.supervisorError}
              </dd>
            </div>
          ) : null}
        </dl>
      )}

      <h3>Controls</h3>
      <div className="dashboard-snapshot__button-row">
        <button
          type="button"
          className="dashboard-snapshot__button"
          data-command={`agent-enable-${agentKey}`}
          disabled={agent.enabled || cmdStatus.kind === "loading"}
          onClick={() => void runCommand("agent.enable")}
        >
          Enable
        </button>
        <button
          type="button"
          className="dashboard-snapshot__button dashboard-snapshot__button--danger"
          data-command={`agent-disable-${agentKey}`}
          disabled={!agent.enabled || cmdStatus.kind === "loading"}
          onClick={() => void runCommand("agent.disable")}
        >
          Disable
        </button>
        <button
          type="button"
          className="dashboard-snapshot__button"
          data-command={`agent-start-${agentKey}`}
          disabled={cmdStatus.kind === "loading"}
          onClick={() => void runCommand("agent.runtime.start")}
        >
          Start
        </button>
        <button
          type="button"
          className="dashboard-snapshot__button"
          data-command={`agent-stop-${agentKey}`}
          disabled={cmdStatus.kind === "loading"}
          onClick={() => void runCommand("agent.runtime.stop")}
        >
          Stop
        </button>
        <button
          type="button"
          className="dashboard-snapshot__button"
          data-command={`agent-restart-${agentKey}`}
          disabled={cmdStatus.kind === "loading"}
          onClick={() => void runCommand("agent.runtime.restart")}
        >
          Restart
        </button>
      </div>
      <AgentCommandStatusLine status={cmdStatus} />
    </section>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Sessions tab
// ──────────────────────────────────────────────────────────────────────────────

type SessionEntry = {
  applicationId?: string;
  runId?: string;
  sessionId: string | null;
  status: string;
  updatedAt?: string;
  startedAt?: string;
  endedAt?: string | null;
};

function SessionsTab({ agentKey }: { agentKey: string }) {
  const [state, setState] = useState<FetchState<{ sessions: SessionEntry[] }>>({
    kind: "loading",
  });

  useEffect(() => {
    void fetchLanternAgentsJson<{ sessions: SessionEntry[] }>(
      `/payload-api/lantern/agents/${agentKey}/sessions`,
    )
      .then((data) => setState({ kind: "loaded", data }))
      .catch((error: unknown) =>
        setState({
          kind: "error",
          message:
            error instanceof Error ? error.message : "Failed to load sessions",
        }),
      );
  }, [agentKey]);

  if (state.kind === "loading") return <p role="status">Loading sessions…</p>;
  if (state.kind === "error")
    return <p className="dashboard-snapshot__muted">{state.message}</p>;

  const { sessions } = state.data;

  return (
    <section aria-label="Agent sessions" className="dashboard-snapshot__card">
      <h2>Sessions</h2>
      {sessions.length === 0 ? (
        <p role="status" className="dashboard-snapshot__empty">
          No sessions recorded.
        </p>
      ) : (
        <div className="dashboard-snapshot__table-wrap">
          <table className="dashboard-snapshot__applications">
            <thead>
              <tr>
                <th scope="col">Session ID</th>
                <th scope="col">Started</th>
                <th scope="col">Ended</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => (
                <tr
                  key={session.sessionId ?? session.runId ?? session.updatedAt}
                >
                  <td>
                    <code>{session.sessionId ?? "—"}</code>
                  </td>
                  <td>
                    {session.startedAt
                      ? new Date(session.startedAt).toISOString()
                      : session.updatedAt
                        ? new Date(session.updatedAt).toISOString()
                        : "—"}
                  </td>
                  <td>
                    {session.endedAt
                      ? new Date(session.endedAt).toISOString()
                      : "—"}
                  </td>
                  <td>{session.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Logs tab
// ──────────────────────────────────────────────────────────────────────────────

function LogsTab({ agentKey }: { agentKey: string }) {
  const [lines, setLines] = useState<string[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);

  const connect = useCallback(() => {
    if (esRef.current) {
      esRef.current.close();
    }
    setLines([]);
    setError(null);
    setConnected(false);

    const es = new EventSource(
      `/payload-api/lantern/agents/${agentKey}/runtime/logs`,
      { withCredentials: true },
    );
    esRef.current = es;

    es.addEventListener("open", () => {
      setConnected(true);
    });

    es.addEventListener("message", (event) => {
      setLines((previous) => [...previous.slice(-999), event.data as string]);
    });

    es.addEventListener("log", (event) => {
      setLines((previous) => [...previous.slice(-999), event.data as string]);
    });

    es.addEventListener("error", () => {
      setConnected(false);
      setError("Log stream disconnected.");
      es.close();
    });
  }, [agentKey]);

  useEffect(() => {
    connect();
    return () => {
      esRef.current?.close();
    };
  }, [connect]);

  return (
    <section aria-label="Agent logs" className="dashboard-snapshot__card">
      <h2>Runtime logs</h2>
      <div className="dashboard-snapshot__button-row">
        <span className={onOffClass(connected)}>
          {connected ? "Connected" : "Disconnected"}
        </span>
        <button
          type="button"
          className="dashboard-snapshot__button"
          onClick={connect}
        >
          Reconnect
        </button>
      </div>
      {error ? <p className="dashboard-snapshot__muted">{error}</p> : null}
      {lines.length === 0 ? (
        <p className="dashboard-snapshot__empty">No log lines received yet.</p>
      ) : (
        <pre
          className="dashboard-snapshot__muted"
          style={{ maxHeight: "40rem", overflow: "auto", fontSize: "0.8em" }}
        >
          {lines.join("\n")}
        </pre>
      )}
    </section>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Configuration tab
// ──────────────────────────────────────────────────────────────────────────────

function ConfigurationTab({
  agent,
  agentKey,
  onCommandDone,
}: {
  agent: EveFleetAgentSnapshot;
  agentKey: string;
  onCommandDone: () => void;
}) {
  const [name, setName] = useState(agent.name);
  const [description, setDescription] = useState(agent.description ?? "");
  const [workerPath, setWorkerPath] = useState(agent.workerPath);
  const [port, setPort] = useState(String(agent.port));
  const [runtimeProfile, setRuntimeProfile] = useState(
    agent.runtimeProfile ?? "",
  );
  const [xmppEnabled, setXmppEnabled] = useState(agent.xmppEnabled);
  const [xmppJid, setXmppJid] = useState(agent.xmppJid ?? "");
  const { status: cmdStatus, run, setStatus: setCmdStatus } = useAgentCommand();

  async function onSubmit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (cmdStatus.kind === "loading") return;

    const portNumber = Number(port);
    if (
      !Number.isInteger(portNumber) ||
      portNumber < 1 ||
      portNumber > 65_535
    ) {
      setCmdStatus({ kind: "error", message: "Port must be 1–65535." });
      return;
    }

    const rawPatch: EveFleetAgentPatch = {};
    if (name !== agent.name) rawPatch.name = name.trim();
    if (description !== (agent.description ?? ""))
      rawPatch.description = description.trim() || null;
    if (workerPath !== agent.workerPath)
      rawPatch.workerPath = workerPath.trim();
    if (portNumber !== agent.port) rawPatch.port = portNumber;
    if ((runtimeProfile.trim() || null) !== agent.runtimeProfile)
      rawPatch.runtimeProfile = runtimeProfile.trim() || null;
    if (xmppEnabled !== agent.xmppEnabled) rawPatch.xmppEnabled = xmppEnabled;
    if ((xmppJid.trim() || null) !== agent.xmppJid)
      rawPatch.xmppJid = xmppJid.trim() || null;

    const parsed = EveFleetAgentPatchSchema.safeParse(rawPatch);
    if (!parsed.success) {
      setCmdStatus({
        kind: "error",
        message:
          parsed.error.issues[0]?.message ?? "No valid fields to update.",
      });
      return;
    }

    const ok = await run(
      {
        type: "agent.update",
        key: EveFleetAgentKeySchema.parse(agentKey),
        input: parsed.data,
      },
      "Agent updated.",
    );
    if (ok) onCommandDone();
  }

  const id = agentKey;

  return (
    <section
      aria-label="Agent configuration"
      className="dashboard-snapshot__card"
    >
      <h2>Configuration</h2>
      <p className="dashboard-snapshot__muted">
        Fields marked with ✦ affect the runtime process and will trigger a
        RunWisp reconciliation.
      </p>
      <form
        className="dashboard-snapshot__command-form"
        onSubmit={(event) => {
          void onSubmit(event);
        }}
        data-section={`agent-config-${id}`}
      >
        <div className="dashboard-snapshot__field-grid">
          {formLabel("Name", `agent-name-${id}`)}
          <input
            id={`agent-name-${id}`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={cmdStatus.kind === "loading"}
            required
          />
          {formLabel("Description", `agent-description-${id}`)}
          <textarea
            id={`agent-description-${id}`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={3}
            disabled={cmdStatus.kind === "loading"}
          />
          {formLabel("Worker path ✦", `agent-worker-path-${id}`)}
          <input
            id={`agent-worker-path-${id}`}
            value={workerPath}
            onChange={(event) => setWorkerPath(event.target.value)}
            disabled={cmdStatus.kind === "loading"}
            required
          />
          {formLabel("Port ✦", `agent-port-${id}`)}
          <input
            id={`agent-port-${id}`}
            type="number"
            min={1}
            max={65_535}
            value={port}
            onChange={(event) => setPort(event.target.value)}
            disabled={cmdStatus.kind === "loading"}
            required
          />
          {formLabel("Runtime profile ✦", `agent-runtime-profile-${id}`)}
          <input
            id={`agent-runtime-profile-${id}`}
            value={runtimeProfile}
            onChange={(event) => setRuntimeProfile(event.target.value)}
            disabled={cmdStatus.kind === "loading"}
            placeholder="(default profile)"
          />
          {formLabel("XMPP JID ✦", `agent-xmpp-jid-${id}`)}
          <input
            id={`agent-xmpp-jid-${id}`}
            value={xmppJid}
            onChange={(event) => setXmppJid(event.target.value)}
            disabled={cmdStatus.kind === "loading"}
          />
        </div>
        <label>
          <input
            type="checkbox"
            checked={xmppEnabled}
            onChange={(event) => setXmppEnabled(event.target.checked)}
            disabled={cmdStatus.kind === "loading"}
          />{" "}
          XMPP enabled ✦
        </label>
        <button
          type="submit"
          className="dashboard-snapshot__button"
          data-command={`agent-update-${id}`}
          disabled={cmdStatus.kind === "loading"}
        >
          Save configuration
        </button>
        <AgentCommandStatusLine status={cmdStatus} />
      </form>
    </section>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Root detail component
// ──────────────────────────────────────────────────────────────────────────────

export function AgentDetailContent() {
  const pathname = usePathname();
  const agentKey = extractAgentKey(pathname);

  const [tab, setTab] = useState<Tab>("overview");
  const [agentState, setAgentState] = useState<
    FetchState<EveFleetAgentSnapshot>
  >({ kind: "loading" });

  const loadAgent = useCallback(() => {
    setAgentState({ kind: "loading" });
    void fetchLanternAgentsJson<{ agent: EveFleetAgentSnapshot }>(
      `/payload-api/lantern/agents/${agentKey}`,
    )
      .then((body) => setAgentState({ kind: "loaded", data: body.agent }))
      .catch((error: unknown) =>
        setAgentState({
          kind: "error",
          message:
            error instanceof Error ? error.message : "Failed to load agent",
        }),
      );
  }, [agentKey]);

  useEffect(() => {
    loadAgent();
  }, [loadAgent]);

  const TABS: { key: Tab; label: string }[] = [
    { key: "overview", label: "Overview" },
    { key: "sessions", label: "Sessions" },
    { key: "logs", label: "Logs" },
    { key: "configuration", label: "Configuration" },
  ];

  return (
    <main className="dashboard-snapshot">
      <header className="dashboard-snapshot__header">
        <h1>
          Agent:{" "}
          {agentState.kind === "loaded" ? agentState.data.name : agentKey}
        </h1>
        <a href="/agents">← Back to fleet</a>
      </header>

      <nav aria-label="Agent tabs" className="dashboard-snapshot__card">
        <div className="dashboard-snapshot__button-row">
          {TABS.map((tabItem) => (
            <button
              key={tabItem.key}
              type="button"
              className="dashboard-snapshot__button"
              aria-current={tab === tabItem.key ? "page" : undefined}
              onClick={() => setTab(tabItem.key)}
            >
              {tabItem.label}
            </button>
          ))}
        </div>
      </nav>

      {agentState.kind === "loading" ? (
        <p role="status">Loading agent…</p>
      ) : agentState.kind === "error" ? (
        <p role="alert" className="dashboard-snapshot__status">
          {agentState.message}
        </p>
      ) : (
        <>
          {tab === "overview" && (
            <OverviewTab
              agent={agentState.data}
              agentKey={agentKey}
              onCommandDone={loadAgent}
            />
          )}
          {tab === "sessions" && <SessionsTab agentKey={agentKey} />}
          {tab === "logs" && <LogsTab agentKey={agentKey} />}
          {tab === "configuration" && (
            <ConfigurationTab
              agent={agentState.data}
              agentKey={agentKey}
              onCommandDone={loadAgent}
            />
          )}
        </>
      )}
    </main>
  );
}
