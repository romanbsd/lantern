import { randomUUID } from "node:crypto";
import type { Sql, TransactionSql } from "postgres";
import {
  ExternalActionAdmissionSchema,
  MastodonDispatchBeginInputSchema,
  MastodonDispatchStartedSchema,
  MastodonDispatchResultSchema,
  MastodonDispatchFinishInputSchema,
  MastodonDispatchCheckpointSchema,
  maxMastodonDispatchCheckpoints,
  mastodonPublicationCapability,
  type MastodonDispatchBeginInput,
  type MastodonDispatchFinishInput,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
export class MastodonDispatchStateError extends Error {
  override readonly name = "MastodonDispatchStateError";
}
type Row = {
  id: string;
  application_id: string;
  action_id: string;
  admission_id: string;
  phase: string;
  record: unknown;
  recorded_at: Date;
};

export class PostgresMastodonDispatchStore {
  constructor(private readonly sql: Sql) {}
  /** Called under the publisher's company/account advisory lock. Cross-app sharing is intentional. */
  async hasUnresolvedPublication(
    companyId: string,
    accountIdentity: string,
    excludeActionId: string,
  ): Promise<"clear" | "unresolved"> {
    const rows = await this.sql`SELECT ea.id FROM external_actions ea
      JOIN applications app ON app.id=ea.application_id AND app.company_id=ea.company_id
      WHERE app.company_id=${companyId} AND ea.action_type=${mastodonPublicationCapability}
        AND ea.request->>'accountIdentity'=${accountIdentity} AND ea.id<>${excludeActionId}
        AND (ea.status='reconciling' OR (ea.status='executing' AND ea.execution_lease_expires_at<=now())
          OR (NOT (ea.status='succeeded' AND ea.response IS NOT NULL AND ea.provider_reference IS NOT NULL)
            AND EXISTS (SELECT 1 FROM mastodon_dispatch_checkpoints s
              LEFT JOIN mastodon_dispatch_checkpoints r ON r.application_id=s.application_id AND r.admission_id=s.admission_id AND r.phase='provider_result'
              WHERE s.application_id=ea.application_id AND s.action_id=ea.id AND s.phase='dispatch_started'
                AND (r.id IS NULL OR r.record->>'outcome' IN ('uncertain','response_recorded'))))) LIMIT 1`;
    return rows[0] ? "unresolved" : "clear";
  }
  async begin(raw: MastodonDispatchBeginInput) {
    const input = MastodonDispatchBeginInputSchema.parse(raw);
    return this.sql.begin(async (tx) => {
      const [row] = await tx<
        { record: unknown }[]
      >`SELECT r.record FROM external_actions a
        JOIN applications app ON app.id=a.application_id AND app.company_id=a.company_id
        JOIN external_action_admissions r ON r.application_id=a.application_id AND r.action_id=a.id
        WHERE a.application_id=${input.applicationId} AND a.id=${input.actionId} AND a.company_id=${input.companyId}
          AND a.status='executing' AND a.execution_lease_id=${input.leaseId} AND a.execution_attempt_count=${input.attempt}
          AND a.execution_lease_expires_at>clock_timestamp() AND a.request_sha256=${input.requestSha256}
          AND r.lease_id=${input.leaseId} AND r.dispatch_sequence=${input.dispatchSequence} AND r.admitted
        FOR UPDATE OF a`;
      if (!row)
        throw new MastodonDispatchStateError(
          "Current admitted execution claim unavailable",
        );
      const a = ExternalActionAdmissionSchema.parse(row.record);
      for (const key of [
        "applicationId",
        "companyId",
        "actionId",
        "leaseId",
        "attempt",
        "dispatchSequence",
        "requestSha256",
      ] as const)
        if (a[key] !== input[key])
          throw new MastodonDispatchStateError(
            "Dispatch admission identity mismatch",
          );
      const [prior] =
        await tx`SELECT id FROM mastodon_dispatch_checkpoints WHERE application_id=${input.applicationId} AND admission_id=${a.id} AND phase='dispatch_started'`;
      if (prior)
        throw new MastodonDispatchStateError(
          "Dispatch intent cannot authorize replay",
        );
      const record = MastodonDispatchStartedSchema.parse({
        ...input,
        id: randomUUID(),
        admissionId: a.id,
        phase: "dispatch_started",
        recordedAt: await readClock(tx),
      });
      await tx`INSERT INTO mastodon_dispatch_checkpoints(application_id,id,action_id,admission_id,phase,record,recorded_at)
        VALUES (${record.applicationId},${record.id},${record.actionId},${record.admissionId},${record.phase},${tx.json(record)},${record.recordedAt})`;
      return record;
    });
  }
  async finish(raw: MastodonDispatchFinishInput) {
    const input = MastodonDispatchFinishInputSchema.parse(raw);
    return this.sql.begin(async (tx) => {
      const [row] = await tx<
        Row[]
      >`SELECT * FROM mastodon_dispatch_checkpoints WHERE application_id=${input.applicationId} AND id=${input.startedId} AND phase='dispatch_started' FOR UPDATE`;
      if (!row)
        throw new MastodonDispatchStateError(
          "Scoped dispatch intent unavailable",
        );
      const start = readMastodonDispatchCheckpoint(row);
      if (start.phase !== "dispatch_started")
        throw new MastodonDispatchStateError("Dispatch intent phase mismatch");
      const record = MastodonDispatchResultSchema.parse({
        ...start,
        ...input,
        id: randomUUID(),
        phase: "provider_result",
        recordedAt: await readClock(tx),
      });
      const [prior] = await tx<
        Row[]
      >`SELECT * FROM mastodon_dispatch_checkpoints WHERE application_id=${input.applicationId} AND admission_id=${start.admissionId} AND phase='provider_result'`;
      if (prior) {
        const existing = readMastodonDispatchCheckpoint(prior);
        if (
          existing.phase !== "provider_result" ||
          existing.startedId !== start.id ||
          canonicalSha256(outcomeFields(existing)) !==
            canonicalSha256(outcomeFields(record))
        )
          throw new MastodonDispatchStateError(
            "Recorded provider outcome conflicts",
          );
        return existing;
      }
      // May complete after lease expiry: observed provider work must not disappear.
      await tx`INSERT INTO mastodon_dispatch_checkpoints(application_id,id,action_id,admission_id,phase,record,recorded_at)
        VALUES (${record.applicationId},${record.id},${record.actionId},${record.admissionId},${record.phase},${tx.json(record)},${record.recordedAt})`;
      return record;
    });
  }
}
function outcomeFields(r: {
  outcome: string;
  failureKind: string | null;
  statusCode: number | null;
  responseSha256: string | null;
}) {
  return {
    outcome: r.outcome,
    failureKind: r.failureKind,
    statusCode: r.statusCode,
    responseSha256: r.responseSha256,
  };
}
async function readClock(tx: TransactionSql) {
  const [r] = await tx<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  if (!r) throw new Error("Dispatch checkpoint clock unavailable");
  return r.now.toISOString();
}
export function readMastodonDispatchCheckpoint(row: Row) {
  const parsed = MastodonDispatchCheckpointSchema.safeParse(row.record);
  if (!parsed.success)
    throw new Error("Stored dispatch checkpoint invalid", {
      cause: parsed.error,
    });
  const r = parsed.data;
  if (
    r.id !== row.id ||
    r.applicationId !== row.application_id ||
    r.actionId !== row.action_id ||
    r.admissionId !== row.admission_id ||
    r.phase !== row.phase ||
    new Date(r.recordedAt).getTime() !== row.recorded_at.getTime()
  )
    throw new Error("Dispatch checkpoint header mismatch");
  return r;
}
export async function readMastodonDispatchSnapshot(
  tx: TransactionSql,
  applicationId: string,
  actionId: string,
  attempt: number,
) {
  const rows = await tx<
    Row[]
  >`SELECT * FROM mastodon_dispatch_checkpoints WHERE application_id=${applicationId} AND action_id=${actionId}
    AND (record->>'attempt')::integer=${attempt} ORDER BY recorded_at DESC,id DESC LIMIT ${maxMastodonDispatchCheckpoints + 1}`;
  return {
    currentAttemptDispatches: rows
      .slice(0, maxMastodonDispatchCheckpoints)
      .map(readMastodonDispatchCheckpoint),
    hasOlderCurrentAttemptDispatches:
      rows.length > maxMastodonDispatchCheckpoints,
  };
}
