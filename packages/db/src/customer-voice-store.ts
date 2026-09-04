import type { CollectionCursor, Evidence } from "@lantern/company-model";
import type { Sql } from "postgres";
import { PostgresEvidenceStore } from "./evidence-store.js";
import { PostgresMeasurementStore } from "./measurement-store.js";

export type CustomerVoiceItemState = {
  companyId: string;
  applicationId: string;
  provider: string;
  stream: string;
  connectionId: string;
  externalKeySha256: string;
  evidence: Evidence;
  lifecycle: "active" | "deleted";
  sourceUpdatedAt: string;
  seenAt: string;
};

export class CustomerVoiceConflictError extends Error {
  override readonly name = "CustomerVoiceConflictError";
}

export class PostgresCustomerVoiceStore {
  private readonly evidence: PostgresEvidenceStore;
  private readonly cursors: PostgresMeasurementStore;

  constructor(private readonly sql: Sql) {
    this.evidence = new PostgresEvidenceStore(sql);
    this.cursors = new PostgresMeasurementStore(sql);
  }

  getCursor(applicationId: string, provider: string, stream: string) {
    return this.cursors.getCursor(applicationId, provider, stream);
  }

  recordCollectionSuccess(cursor: CollectionCursor) {
    return this.cursors.recordCollectionSuccess(cursor);
  }

  recordCollectionFailure(cursor: CollectionCursor) {
    return this.cursors.recordCollectionFailure(cursor);
  }

  async recordItem(
    input: CustomerVoiceItemState,
  ): Promise<"created" | "updated" | "unchanged" | "stale"> {
    const evidence = await this.evidence.record(input.evidence);
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const currentRows = await transaction<
        Array<{ current_evidence_id: string; source_updated_at: Date }>
      >`
        SELECT current_evidence_id, source_updated_at
          FROM customer_voice_items
         WHERE application_id = ${input.applicationId}
           AND provider = ${input.provider} AND stream = ${input.stream}
           AND external_key_sha256 = ${input.externalKeySha256}
         FOR UPDATE
      `;
      const current = currentRows[0];
      if (!current) {
        await transaction`
          INSERT INTO customer_voice_items (
            application_id, company_id, provider, stream, connection_id,
            external_key_sha256, current_evidence_id, lifecycle,
            source_updated_at, first_seen_at, last_seen_at
          ) VALUES (
            ${input.applicationId}, ${input.companyId}, ${input.provider},
            ${input.stream}, ${input.connectionId}, ${input.externalKeySha256},
            ${evidence.id}, ${input.lifecycle}, ${input.sourceUpdatedAt},
            ${input.seenAt}, ${input.seenAt}
          )
        `;
        return "created";
      }
      const incomingTime = new Date(input.sourceUpdatedAt).getTime();
      const currentTime = current.source_updated_at.getTime();
      if (incomingTime < currentTime) return "stale";
      if (incomingTime === currentTime) {
        if (current.current_evidence_id !== evidence.id) {
          throw new CustomerVoiceConflictError(
            "A customer voice source version changed without a newer timestamp",
          );
        }
        await transaction`
          UPDATE customer_voice_items SET last_seen_at = GREATEST(last_seen_at, ${input.seenAt})
           WHERE application_id = ${input.applicationId}
             AND provider = ${input.provider} AND stream = ${input.stream}
             AND external_key_sha256 = ${input.externalKeySha256}
        `;
        return "unchanged";
      }
      await transaction`
        UPDATE customer_voice_items SET current_evidence_id = ${evidence.id},
               lifecycle = ${input.lifecycle}, source_updated_at = ${input.sourceUpdatedAt},
               last_seen_at = GREATEST(last_seen_at, ${input.seenAt})
         WHERE application_id = ${input.applicationId}
           AND provider = ${input.provider} AND stream = ${input.stream}
           AND external_key_sha256 = ${input.externalKeySha256}
      `;
      return "updated";
    });
  }
}
