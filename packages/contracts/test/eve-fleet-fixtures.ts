import { EveFleetAgentSchema, type EveFleetAgent } from "../src/eve-fleet.js";

/** Shared Eve fleet agent fixture for unit tests across packages. */
export function eveFleetAgentFixture(
  overrides: Partial<EveFleetAgent> & Pick<EveFleetAgent, "key">,
): EveFleetAgent {
  const key = overrides.key;
  return EveFleetAgentSchema.parse({
    key,
    name: overrides.name ?? String(key),
    description: overrides.description ?? null,
    enabled: overrides.enabled ?? true,
    workerPath:
      overrides.workerPath ??
      `/opt/lantern/current/apps/eve-marketing-team/agents/${String(key)}`,
    port: overrides.port ?? 20_200,
    runtimeProfile: overrides.runtimeProfile ?? null,
    xmppEnabled: overrides.xmppEnabled ?? false,
    xmppJid: overrides.xmppJid ?? null,
    desiredRevision: overrides.desiredRevision ?? 1,
    appliedRevision: overrides.appliedRevision ?? null,
    lastReconcileAt: overrides.lastReconcileAt ?? null,
    lastReconcileStatus: overrides.lastReconcileStatus ?? null,
    lastReconcileError: overrides.lastReconcileError ?? null,
    archivedAt: overrides.archivedAt ?? null,
    createdAt: overrides.createdAt ?? "2026-09-06T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-09-06T00:00:00.000Z",
  });
}
