import {
  CapabilityAutonomyActorSchema,
  PlatformEmergencyStopStateSchema,
  SetPlatformEmergencyStopInputSchema,
  type CapabilityAutonomyActor,
  type PlatformEmergencyStopState,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import type { Sql } from "postgres";

type StopRow = {
  stopped: boolean;
  version: string;
  updated_at: Date;
  actor_kind: CapabilityAutonomyActor["kind"];
  actor_id: string;
  reason: string;
  request_id: string | null;
};

type CommandRow = StopRow & {
  request_sha256: string;
};

export class PlatformEmergencyStopUnavailableError extends Error {
  override readonly name = "PlatformEmergencyStopUnavailableError";
}

export class PlatformEmergencyStopConflictError extends Error {
  override readonly name = "PlatformEmergencyStopConflictError";
}

export class PlatformEmergencyStopAuthorityError extends Error {
  override readonly name = "PlatformEmergencyStopAuthorityError";
}

const mapState = (row: StopRow): PlatformEmergencyStopState =>
  PlatformEmergencyStopStateSchema.parse({
    stopped: row.stopped,
    version: Number(row.version),
    updatedAt: row.updated_at.toISOString(),
    actor: { kind: row.actor_kind, id: row.actor_id },
    reason: row.reason,
    requestId: row.request_id,
  });

/** One authoritative global stop shared by preview, worker claim and CLI. */
export class PostgresPlatformEmergencyStopStore {
  constructor(private readonly sql: Sql) {}

  async current(): Promise<PlatformEmergencyStopState> {
    const [row] = await this.sql<StopRow[]>`
      SELECT stopped, version, updated_at, actor_kind, actor_id, reason,
             request_id
        FROM platform_emergency_stop WHERE singleton
    `;
    if (!row) throw new PlatformEmergencyStopUnavailableError();
    return mapState(row);
  }

  async isStopped(): Promise<boolean> {
    return (await this.current()).stopped;
  }

  async set(
    rawInput: unknown,
    rawActor: CapabilityAutonomyActor,
    now: Date = new Date(),
  ): Promise<{ state: PlatformEmergencyStopState; replayed: boolean }> {
    const input = SetPlatformEmergencyStopInputSchema.parse(rawInput);
    const actor = CapabilityAutonomyActorSchema.parse(rawActor);
    if (!input.stopped && actor.kind !== "human") {
      throw new PlatformEmergencyStopAuthorityError(
        "Only a human may release the platform emergency stop",
      );
    }
    const requestSha256 = canonicalSha256({ input, actor });
    const updatedAt = now.toISOString();
    return this.sql.begin(async (transaction) => {
      const [current] = await transaction<StopRow[]>`
        SELECT stopped, version, updated_at, actor_kind, actor_id, reason,
               request_id
          FROM platform_emergency_stop WHERE singleton FOR UPDATE
      `;
      if (!current) throw new PlatformEmergencyStopUnavailableError();
      const [prior] = await transaction<CommandRow[]>`
        SELECT stopped, version, updated_at, actor_kind, actor_id, reason,
               request_id, request_sha256
          FROM platform_emergency_stop_commands
         WHERE request_id = ${input.requestId}
      `;
      if (prior) {
        if (prior.request_sha256 !== requestSha256)
          throw new PlatformEmergencyStopConflictError(
            "Request ID was reused with different stop intent",
          );
        return { state: mapState(prior), replayed: true };
      }
      const [row] = await transaction<StopRow[]>`
        UPDATE platform_emergency_stop
           SET stopped = ${input.stopped}, version = version + 1,
               updated_at = ${updatedAt}, actor_kind = ${actor.kind},
               actor_id = ${actor.id}, reason = ${input.reason},
               request_id = ${input.requestId}
         WHERE singleton
        RETURNING stopped, version, updated_at, actor_kind, actor_id, reason,
                  request_id
      `;
      if (!row) throw new PlatformEmergencyStopUnavailableError();
      await transaction`
        INSERT INTO platform_emergency_stop_commands (
          request_id, request_sha256, stopped, version, updated_at,
          actor_kind, actor_id, reason
        ) VALUES (
          ${input.requestId}, ${requestSha256}, ${row.stopped},
          ${row.version}, ${row.updated_at}, ${row.actor_kind},
          ${row.actor_id}, ${row.reason}
        )
      `;
      return { state: mapState(row), replayed: false };
    });
  }
}
