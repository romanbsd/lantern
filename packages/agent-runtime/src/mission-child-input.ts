import { z } from "zod";

const metadata = z
  .object({ missionId: z.uuid(), cycle: z.number().int().nonnegative() })
  .strict();

/** Keep orchestration metadata in the run audit, outside strict capability payloads. */
export function parseMissionChildInput<T>(
  schema: z.ZodType<T>,
  raw: unknown,
): T {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    return schema.parse(raw);
  const { missionId, cycle, ...payload } = raw as Record<string, unknown>;
  if (missionId === undefined && cycle === undefined) return schema.parse(raw);
  metadata.parse({ missionId, cycle });
  return schema.parse(payload);
}
