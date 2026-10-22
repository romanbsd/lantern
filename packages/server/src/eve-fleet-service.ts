import {
  EveFleetAgentKeySchema,
  EveFleetListResponseSchema,
  EveFleetAgentSnapshotSchema,
  eveFleetServiceName,
  type EveFleetAgent,
  type EveFleetAgentPatch,
  type EveFleetAgentSnapshot,
  type EveFleetListResponse,
  type EveFleetRuntimeStatus,
} from "@lantern/contracts";
import type { EveFleetStore } from "@lantern/db";
import {
  checkEveHttpHealth,
  composeEveFleetRuntime,
  eveFleetAgentSnapshot,
  loadEveFleetRuntimeMap,
  reconcileEveFleetLocked,
  RunWispClientError,
  type EveFleetReconcilePaths,
  type EveFleetReconcileResult,
  type RunWispUnixClient,
} from "@lantern/runwisp";
import {
  normalizeError,
  type AuditRecorder,
  type LanternLogger,
} from "@lantern/observability";

export type EveFleetOps = {
  store: EveFleetStore;
  runwisp: RunWispUnixClient;
  paths: EveFleetReconcilePaths;
  audit: AuditRecorder;
  logger?: LanternLogger;
  fetchImpl?: typeof fetch;
};

export class EveFleetService {
  constructor(private readonly ops: EveFleetOps) {}

  async list(): Promise<EveFleetListResponse> {
    const agents = await this.ops.store.list();
    const { runtimeByKey, supervisorError } = await loadEveFleetRuntimeMap(
      agents,
      this.ops.runwisp,
      this.ops.fetchImpl,
    );
    if (supervisorError !== null) {
      this.ops.logger?.warn(
        {
          eventType: "agent.runtime.supervisor_unreachable",
          supervisorError,
        },
        "RunWisp supervisor is unreachable while listing the Eve fleet",
      );
    }
    const snapshots = agents.map((agent) =>
      eveFleetAgentSnapshot(agent, runtimeByKey.get(agent.key) ?? null),
    );
    const supervisorReachable = snapshots.every(
      (agent) => agent.runtime?.supervisorReachable !== false,
    );
    return EveFleetListResponseSchema.parse({
      generatedAt: new Date().toISOString(),
      summary: {
        agents: snapshots.length,
        enabled: snapshots.filter((agent) => agent.enabled).length,
        running: snapshots.filter(
          (agent) => agent.runtime?.processState === "running",
        ).length,
        unhealthy: snapshots.filter(
          (agent) =>
            agent.enabled &&
            agent.runtime !== null &&
            agent.runtime.health === "fail",
        ).length,
        drift: snapshots.filter((agent) => agent.drift).length,
        supervisorReachable,
      },
      agents: snapshots,
    });
  }

  async get(key: string): Promise<EveFleetAgentSnapshot | null> {
    const agent = await this.ops.store.get(key);
    if (!agent) return null;
    const runtime = await this.runtimeFor(agent);
    return EveFleetAgentSnapshotSchema.parse(
      eveFleetAgentSnapshot(agent, runtime),
    );
  }

  async runtimeStatus(key: string): Promise<EveFleetRuntimeStatus | null> {
    const agent = await this.ops.store.get(key);
    if (!agent) return null;
    return this.runtimeFor(agent);
  }

  async update(
    key: string,
    patch: EveFleetAgentPatch,
    actorId: string,
  ): Promise<EveFleetAgentSnapshot> {
    const { agent, runtimeAffecting } = await this.ops.store.update(key, patch);
    await this.ops.audit({
      eventType: "agent.updated",
      message: `Eve fleet agent ${key} updated`,
      actor: { kind: "human", id: actorId },
      metadata: { key, runtimeAffecting, patch },
    });
    if (runtimeAffecting) {
      await this.reconcile(actorId);
    }
    const runtime = await this.runtimeFor(agent);
    return EveFleetAgentSnapshotSchema.parse(
      eveFleetAgentSnapshot(agent, runtime),
    );
  }

  async setEnabled(
    key: string,
    enabled: boolean,
    actorId: string,
  ): Promise<EveFleetAgentSnapshot> {
    return this.update(key, { enabled }, actorId);
  }

  async runtimeAction(
    key: string,
    action: "start" | "stop" | "restart",
    actorId: string,
  ): Promise<EveFleetRuntimeStatus> {
    const parsedKey = EveFleetAgentKeySchema.parse(key);
    const agent = await this.ops.store.get(parsedKey);
    if (!agent) throw new Error(`Eve fleet agent not found: ${key}`);
    const serviceName = eveFleetServiceName(agent.key);
    if (action === "stop") await this.ops.runwisp.stopTask(serviceName);
    else if (action === "start") await this.ops.runwisp.startTask(serviceName);
    else await this.ops.runwisp.restartTask(serviceName);
    await this.ops.audit({
      eventType: `agent.runtime.${action}ed`,
      message: `Eve fleet agent ${key} ${action}`,
      actor: { kind: "human", id: actorId },
      metadata: { key, serviceName },
    });
    return this.runtimeFor(agent);
  }

  async reconcile(actorId: string): Promise<EveFleetReconcileResult> {
    const result = await reconcileEveFleetLocked({
      store: this.ops.store,
      runwisp: this.ops.runwisp,
      paths: this.ops.paths,
      healthCheck: (agents) =>
        checkEveHttpHealth(agents, this.ops.fetchImpl ?? fetch),
    });
    await this.ops.audit({
      eventType: result.applied
        ? "agent.reconcile.applied"
        : "agent.reconcile.failed",
      level: result.applied ? "info" : "error",
      message: result.applied
        ? "Eve fleet reconciled"
        : "Eve fleet reconcile failed",
      actor: { kind: "human", id: actorId },
      metadata: {
        desiredRevision: result.desiredRevision,
        error: result.error,
        services: result.enabledServiceNames,
      },
    });
    return result;
  }

  private async runtimeFor(
    agent: EveFleetAgent,
  ): Promise<EveFleetRuntimeStatus> {
    let supervisorError: string | null = null;
    let task = null;
    try {
      task = await this.ops.runwisp.getTask(eveFleetServiceName(agent.key));
    } catch (error) {
      supervisorError =
        error instanceof RunWispClientError || error instanceof Error
          ? error.message
          : "supervisor unreachable";
      this.ops.logger?.warn(
        {
          err: normalizeError(error),
          eventType: "agent.runtime.supervisor_unreachable",
          key: agent.key,
          serviceName: eveFleetServiceName(agent.key),
        },
        "RunWisp supervisor is unreachable while reading Eve agent runtime",
      );
    }
    return composeEveFleetRuntime({
      agent,
      task,
      supervisorError,
      client: this.ops.runwisp,
      ...(this.ops.fetchImpl ? { fetchImpl: this.ops.fetchImpl } : {}),
    });
  }
}
