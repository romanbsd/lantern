import { z } from "zod";
import { CapabilityAutonomyActorSchema } from "./capability-autonomy.js";
import { IsoDateTimeSchema } from "./common.js";

export const PlatformEmergencyStopStateSchema = z
  .object({
    stopped: z.boolean(),
    version: z.number().int().nonnegative(),
    updatedAt: IsoDateTimeSchema,
    actor: CapabilityAutonomyActorSchema,
    reason: z.string().trim().min(1).max(1_000),
    requestId: z.uuid().nullable(),
  })
  .strict();
export type PlatformEmergencyStopState = z.infer<
  typeof PlatformEmergencyStopStateSchema
>;

export const SetPlatformEmergencyStopInputSchema = z
  .object({
    requestId: z.uuid(),
    stopped: z.boolean(),
    reason: z.string().trim().min(1).max(1_000),
  })
  .strict();
export type SetPlatformEmergencyStopInput = z.infer<
  typeof SetPlatformEmergencyStopInputSchema
>;
