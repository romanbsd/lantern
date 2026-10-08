import {
  ApplicationIdSchema,
  ExternalActionAdmissionSchema,
  ExternalActionAdmissionHistoryQuerySchema,
  parseExternalActionAdmissionHistory,
  mastodonPublicationCapability,
  ExternalActionTriageInputSchema,
  ExternalActionTriageReceiptSchema,
  MastodonTriageFailureCodeSchema,
  maxExternalActionTriageAdmissions,
  type MastodonTriageFailureCode,
} from "@lantern/contracts";
import {
  classifyExternalActionTriage,
  parseExternalActionTriage,
} from "@lantern/core";
import { z } from "zod";
import { readMastodonDispatchGapSnapshot } from "./mastodon-dispatch-gap-store.js";
import type { Sql } from "postgres";
import {
  readMastodonDispatchSnapshot,
  readMastodonReconciliationSnapshot,
} from "./mastodon-dispatch-store.js";

export class ExternalActionAdmissionNotFoundError extends Error {
  override readonly name = "ExternalActionAdmissionNotFoundError";
}

type AdmissionRow = {
  id: string;
  application_id: string;
  action_id: string;
  lease_id: string;
  dispatch_sequence: number;
  request_sha256: string;
  policy_revision_id: string | null;
  admitted: boolean;
  record: unknown;
  evaluated_at: Date;
};
type ActionRow = {
  application_id: string;
  action_id: string;
  company_id: string;
  status: string;
  action_sha256: string;
  execution_attempt_count: number;
  completed_at: Date | null;
  response_recorded: boolean;
  provider_reference_recorded: boolean;
};
type Row = AdmissionRow & ActionRow;

/** Immutable history and separately labelled current metadata; never invokes dispatch. */
export class PostgresExternalActionAdmissionReadStore {
  constructor(private readonly sql: Sql) {}
  async list(rawApplicationId: string, rawQuery: unknown = {}) {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const query = ExternalActionAdmissionHistoryQuerySchema.parse(rawQuery);
    return this.sql.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        const [app] =
          await tx`SELECT id FROM applications WHERE id=${applicationId}`;
        if (!app)
          throw new ExternalActionAdmissionNotFoundError(
            "Application, action or cursor not found",
          );
        if (query.actionId) {
          const [action] = await tx`SELECT a.id FROM external_actions a
          JOIN applications app ON app.id=a.application_id AND app.company_id=a.company_id
          WHERE a.application_id=${applicationId} AND a.id=${query.actionId} AND a.action_type=${mastodonPublicationCapability}`;
          if (!action)
            throw new ExternalActionAdmissionNotFoundError(
              "Application, action or cursor not found",
            );
        }
        const filter = tx`a.application_id=${applicationId}
        ${query.actionId ? tx`AND a.action_id=${query.actionId}` : tx``}
        ${query.decision ? tx`AND a.admitted=${query.decision === "allowed"}` : tx``}`;
        if (query.cursor) {
          const [cursor] =
            await tx`SELECT a.id FROM external_action_admissions a WHERE ${filter} AND a.id=${query.cursor}`;
          if (!cursor)
            throw new ExternalActionAdmissionNotFoundError(
              "Application, action or cursor not found",
            );
        }
        // Keep exact PostgreSQL timestamp precision in keyset comparisons; never round through JS Date.
        const rows = await tx<
          Row[]
        >`SELECT a.*, c.company_id, c.status, c.request_sha256 AS action_sha256,
        c.execution_attempt_count, c.completed_at, c.response IS NOT NULL AS response_recorded,
        c.provider_reference IS NOT NULL AS provider_reference_recorded
        FROM external_action_admissions a
        JOIN external_actions c ON c.application_id=a.application_id AND c.id=a.action_id
        JOIN applications app ON app.id=c.application_id AND app.company_id=c.company_id
        WHERE ${filter} AND c.action_type=${mastodonPublicationCapability}
        ${
          query.cursor
            ? tx`AND (a.evaluated_at,a.id) <
          (SELECT evaluated_at,id FROM external_action_admissions WHERE application_id=${applicationId} AND id=${query.cursor})`
            : tx``
        }
        ORDER BY a.evaluated_at DESC,a.id DESC LIMIT ${query.limit + 1}`;
        const items = rows.slice(0, query.limit).map((row) => {
          return {
            admission: readAdmissionRecord(row),
            currentAction: actionMetadata(row),
          };
        });
        const [clock] = await tx<
          { now: Date }[]
        >`SELECT clock_timestamp() AS now`;
        if (!clock) throw new Error("Admission history clock unavailable");
        try {
          return parseExternalActionAdmissionHistory(applicationId, query, {
            applicationId,
            readCompletedAt: clock.now.toISOString(),
            items,
            nextCursor:
              rows.length > query.limit ? items.at(-1)?.admission.id : null,
            dispatchPermissionGranted: false,
          });
        } catch (cause) {
          throw new Error("Stored admission diagnostic is invalid", { cause });
        }
      },
    );
  }

  async diagnose(rawApplicationId: string, rawActionId: string) {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const actionId = z.uuid().parse(rawActionId);
    return this.sql.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        const [row] = await tx<
          (ActionRow & { last_error_code: string | null })[]
        >`
        SELECT c.application_id,c.id AS action_id,c.company_id,c.status,c.request_sha256 AS action_sha256,
          c.execution_attempt_count,c.completed_at,c.last_error_code,
          c.response IS NOT NULL AS response_recorded,c.provider_reference IS NOT NULL AS provider_reference_recorded
        FROM external_actions c JOIN applications app ON app.id=c.application_id AND app.company_id=c.company_id
        WHERE c.application_id=${applicationId} AND c.id=${actionId} AND c.action_type=${mastodonPublicationCapability}`;
        if (!row)
          throw new ExternalActionAdmissionNotFoundError(
            "Application, action or cursor not found",
          );
        // Filter before LIMIT: old attempt receipts cannot become current-attempt proof.
        const receipts = await tx<
          AdmissionRow[]
        >`SELECT a.* FROM external_action_admissions a
        WHERE a.application_id=${applicationId} AND a.action_id=${actionId}
          AND (a.record->>'attempt')::integer=${row.execution_attempt_count}
        ORDER BY a.evaluated_at DESC,a.id DESC LIMIT ${maxExternalActionTriageAdmissions + 1}`;
        const failure = MastodonTriageFailureCodeSchema.safeParse(
          row.last_error_code,
        );
        let lastFailureCode: MastodonTriageFailureCode | null = null;
        if (row.last_error_code !== null)
          lastFailureCode = failure.success ? failure.data : "unrecognized";
        const [clock] = await tx<
          { now: Date }[]
        >`SELECT clock_timestamp() AS now`;
        if (!clock) throw new Error("Triage clock unavailable");
        try {
          const input = ExternalActionTriageInputSchema.parse({
            ...(await readMastodonDispatchGapSnapshot(
              tx,
              applicationId,
              actionId,
              row.execution_attempt_count,
            )),
            ...(await readMastodonReconciliationSnapshot(
              tx,
              applicationId,
              actionId,
              row.execution_attempt_count,
            )),
            ...(await readMastodonDispatchSnapshot(
              tx,
              applicationId,
              actionId,
              row.execution_attempt_count,
            )),
            currentAction: actionMetadata(row),
            lastFailureCode,
            currentAttemptAdmissions: receipts
              .slice(0, maxExternalActionTriageAdmissions)
              .map((r) =>
                ExternalActionTriageReceiptSchema.strip().parse(
                  readAdmissionRecord(r),
                ),
              ),
            hasOlderCurrentAttemptAdmissions:
              receipts.length > maxExternalActionTriageAdmissions,
          });
          return parseExternalActionTriage(applicationId, actionId, {
            ...input,
            version: "mastodon_refusal_triage_v1",
            readCompletedAt: clock.now.toISOString(),
            classification: classifyExternalActionTriage(input),
            advisoryOnly: true,
            dispatchPermissionGranted: false,
            replayPermissionGranted: false,
          });
        } catch (cause) {
          throw new Error("Stored action triage is invalid", { cause });
        }
      },
    );
  }
}

function actionMetadata(row: ActionRow) {
  return {
    id: row.action_id,
    applicationId: row.application_id,
    companyId: row.company_id,
    capability: mastodonPublicationCapability,
    requestSha256: row.action_sha256,
    status: row.status,
    attemptCount: row.execution_attempt_count,
    completedAt: row.completed_at?.toISOString() ?? null,
    responseRecorded: row.response_recorded,
    providerReferenceRecorded: row.provider_reference_recorded,
  };
}

function readAdmissionRecord(row: AdmissionRow) {
  const parsed = ExternalActionAdmissionSchema.safeParse(row.record);
  if (!parsed.success)
    throw new Error("Stored admission is invalid", { cause: parsed.error });
  const a = parsed.data;
  if (
    a.id !== row.id ||
    a.applicationId !== row.application_id ||
    a.actionId !== row.action_id ||
    a.leaseId !== row.lease_id ||
    a.dispatchSequence !== row.dispatch_sequence ||
    a.requestSha256 !== row.request_sha256 ||
    a.admitted !== row.admitted ||
    a.evaluation.policyRevisionId !== row.policy_revision_id ||
    new Date(a.evaluatedAt).getTime() !== row.evaluated_at.getTime()
  )
    throw new Error("Stored admission header mismatch");
  return a;
}
