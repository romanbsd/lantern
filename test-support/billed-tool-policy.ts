import { randomUUID } from "node:crypto";
import {
  CapabilityAutonomyPolicyBodySchema,
  unifapiPublicDataCapability,
} from "../packages/contracts/src/index.js";
import {
  canonicalSha256,
  PostgresCapabilityAutonomyStore,
} from "../packages/db/src/index.js";

/** Explicit operator admission in fixtures; never a production bootstrap default. */
export async function enableBilledToolPolicy(
  sql: ConstructorParameters<typeof PostgresCapabilityAutonomyStore>[0],
  applicationId: string,
) {
  await sql`INSERT INTO application_controls (application_id, external_actions_enabled)
    VALUES (${applicationId}, true) ON CONFLICT (application_id)
    DO UPDATE SET external_actions_enabled = true`;
  const store = new PostgresCapabilityAutonomyStore(sql);
  const actor = { kind: "human" as const, id: "fixture-operator" };
  const now = new Date().toISOString();
  const policy = CapabilityAutonomyPolicyBodySchema.parse({
    capability: unifapiPublicDataCapability,
    actionType: "billed_tool_call",
    autonomyLevel: "bounded_spend",
    maxRiskClass: 1,
    reversibleOnly: true,
    permittedAudienceClasses: ["internal"],
    maxAudienceSize: 0,
    timeWindows: null,
    maxSpendPerActionMicros: "1000000",
    rollingSpendCeiling: null,
    evidence: { minimumCount: 0, maxAgeSeconds: 3600 },
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    expiresAt: "2100-01-01T00:00:00.000Z",
  });
  const draft = await store.createDraft({
    applicationId,
    id: randomUUID(),
    requestId: randomUUID(),
    requestSha256: canonicalSha256({ policy, actor }),
    policy,
    policySha256: canonicalSha256(policy),
    actor,
    reason: "fixture public read",
    now,
  });
  const activation = await store.activate({
    applicationId,
    revisionId: draft.result.revision.id,
    expectedActiveRevisionId: null,
    requestId: randomUUID(),
    requestSha256: canonicalSha256({
      revisionId: draft.result.revision.id,
      actor,
    }),
    actor,
    reason: "fixture operator approval",
    now,
  });
  return activation.result.revision;
}
