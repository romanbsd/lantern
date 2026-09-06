import { z } from "zod";

export const EveFleetAgentKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/, "Agent key must match [a-z][a-z0-9-]*")
  .brand<"EveFleetAgentKey">();
export type EveFleetAgentKey = z.infer<typeof EveFleetAgentKeySchema>;

export const EveFleetReconcileStatusSchema = z.enum([
  "pending",
  "applied",
  "failed",
]);
export type EveFleetReconcileStatus = z.infer<
  typeof EveFleetReconcileStatusSchema
>;

export const EveFleetAgentSchema = z
  .object({
    key: EveFleetAgentKeySchema,
    name: z.string().min(1).max(200),
    description: z.string().max(4_000).nullable(),
    enabled: z.boolean(),
    workerPath: z.string().min(1).max(1_000),
    port: z.number().int().min(1).max(65_535),
    runtimeProfile: z.string().min(1).max(200).nullable(),
    xmppEnabled: z.boolean(),
    xmppJid: z.string().min(1).max(500).nullable(),
    desiredRevision: z.number().int().positive(),
    appliedRevision: z.number().int().positive().nullable(),
    lastReconcileAt: z.iso.datetime({ offset: true }).nullable(),
    lastReconcileStatus: EveFleetReconcileStatusSchema.nullable(),
    lastReconcileError: z.string().max(4_000).nullable(),
    archivedAt: z.iso.datetime({ offset: true }).nullable(),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .strict();
export type EveFleetAgent = z.infer<typeof EveFleetAgentSchema>;

export const EveFleetAgentPatchSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(4_000).nullable().optional(),
    enabled: z.boolean().optional(),
    workerPath: z.string().min(1).max(1_000).optional(),
    port: z.number().int().min(1).max(65_535).optional(),
    runtimeProfile: z.string().min(1).max(200).nullable().optional(),
    xmppEnabled: z.boolean().optional(),
    xmppJid: z.string().min(1).max(500).nullable().optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "At least one field must be supplied",
  );
export type EveFleetAgentPatch = z.infer<typeof EveFleetAgentPatchSchema>;

export const EveFleetProcessStateSchema = z.enum([
  "running",
  "stopped",
  "restarting",
  "fatal",
  "absent",
  "unknown",
]);
export type EveFleetProcessState = z.infer<typeof EveFleetProcessStateSchema>;

export const EveFleetHealthStateSchema = z.enum([
  "ok",
  "fail",
  "unknown",
  "skipped",
]);
export type EveFleetHealthState = z.infer<typeof EveFleetHealthStateSchema>;

export const EveFleetRuntimeStatusSchema = z
  .object({
    key: EveFleetAgentKeySchema,
    serviceName: z.string().min(1),
    processState: EveFleetProcessStateSchema,
    health: EveFleetHealthStateSchema,
    healthLatencyMs: z.number().int().nonnegative().nullable(),
    endpoint: z.url(),
    lastExitCode: z.number().int().nullable(),
    supervisorReachable: z.boolean(),
    supervisorError: z.string().max(4_000).nullable(),
  })
  .strict();
export type EveFleetRuntimeStatus = z.infer<typeof EveFleetRuntimeStatusSchema>;

export const EveFleetAgentSnapshotSchema = EveFleetAgentSchema.extend({
  serviceName: z.string().min(1),
  runtime: EveFleetRuntimeStatusSchema.nullable(),
  drift: z.boolean(),
}).strict();
export type EveFleetAgentSnapshot = z.infer<typeof EveFleetAgentSnapshotSchema>;

export const EveFleetSummarySchema = z
  .object({
    agents: z.number().int().nonnegative(),
    enabled: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    unhealthy: z.number().int().nonnegative(),
    drift: z.number().int().nonnegative(),
    supervisorReachable: z.boolean(),
  })
  .strict();
export type EveFleetSummary = z.infer<typeof EveFleetSummarySchema>;

export const EveFleetListResponseSchema = z
  .object({
    generatedAt: z.iso.datetime({ offset: true }),
    summary: EveFleetSummarySchema,
    agents: z.array(EveFleetAgentSnapshotSchema),
  })
  .strict();
export type EveFleetListResponse = z.infer<typeof EveFleetListResponseSchema>;

export const MARKETING_EVE_FLEET_ROLES = [
  "director",
  "researcher",
  "growth-analyst",
  "aso-release-manager",
  "content-strategist",
  "creative-producer",
  "quality-compliance-editor",
  "lifecycle-manager",
] as const;

export const MARKETING_EVE_FLEET_BASE_PORT = 20_200;

export function eveFleetServiceName(key: string): string {
  return `eve-${key}`;
}

export function eveFleetEndpoint(port: number): string {
  return `http://127.0.0.1:${String(port)}`;
}

export function eveFleetHealthUrl(port: number): string {
  return `http://127.0.0.1:${String(port)}/eve/v1/health`;
}

/** Fields that require RunWisp reconciliation when changed. */
export const EVE_FLEET_RUNTIME_AFFECTING_FIELDS = [
  "enabled",
  "workerPath",
  "port",
  "runtimeProfile",
  "xmppEnabled",
  "xmppJid",
] as const satisfies readonly (keyof EveFleetAgentPatch)[];

export function eveFleetPatchIsRuntimeAffecting(
  patch: EveFleetAgentPatch,
): boolean {
  return EVE_FLEET_RUNTIME_AFFECTING_FIELDS.some(
    (field) => patch[field] !== undefined,
  );
}
