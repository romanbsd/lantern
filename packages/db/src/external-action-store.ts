import { randomUUID } from "node:crypto";
import type { ExternalAction } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import type { Sql, TransactionSql } from "postgres";
import { insertCompanyEvent } from "./company-event-store.js";
import {
  ExternalActionAutonomyCandidateSchema,
  githubIssueCreateCapability,
  GooglePlayPublicationActionRequestSchema,
  googlePlayListingPublicationCapability,
  type ExternalActionAutonomyCandidate,
} from "@lantern/contracts";
import { z } from "zod";
import { gitHubIssueCreateRequestSha256 } from "@lantern/core";
import { canonicalSha256 } from "./canonical-json.js";
import {
  listingPublicationAdmission,
  listingPublicationAllowed,
} from "./listing-publication-guard.js";

export type ExternalActionApproval = {
  id: string;
  applicationId: string;
  externalActionId: string;
  requestSha256: string;
  status: "pending" | "approved" | "rejected";
  requestedAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  reason: string | null;
};

export type ExternalActionClaim = {
  action: ExternalAction;
  leaseId: string;
  attempt: number;
};

export type ExternalActionExecutionResult = {
  response: unknown;
  providerReference: string | null;
};

type ExternalActionRow = {
  id: string;
  company_id: string;
  application_id: string;
  run_id: string | null;
  approval_id: string | null;
  action_type: string;
  risk_class: number;
  request: unknown;
  idempotency_key: string;
  request_sha256: string;
  status: ExternalAction["status"];
  created_at: Date;
  trace_id: string;
  causation_id: string | null;
  correlation_id: string | null;
  provenance: ExternalAction["provenance"];
  created_by_kind: ExternalAction["createdBy"]["kind"];
  created_by_id: string;
  provider_reference: string | null;
  response?: unknown;
  execution_lease_id?: string | null;
  execution_attempt_count?: number;
};

type ApprovalRow = {
  id: string;
  application_id: string;
  external_action_id: string;
  request_sha256: string;
  status: ExternalActionApproval["status"];
  requested_at: Date;
  resolved_at: Date | null;
  resolved_by: string | null;
  reason: string | null;
};

export class ExternalActionConflictError extends Error {
  override readonly name = "ExternalActionConflictError";
}

export class ExternalActionNotFoundError extends Error {
  override readonly name = "ExternalActionNotFoundError";
}

export class ExternalActionApprovalStateError extends Error {
  override readonly name = "ExternalActionApprovalStateError";
}

/** Resolve the exact pending approval in the caller's transaction. */
export async function resolveExternalActionApprovalInTransaction(
  transaction: TransactionSql,
  action: Readonly<ExternalAction>,
  status: "approved" | "rejected",
  actorId: string,
  reason: string | null,
  onResolved?: (
    transaction: TransactionSql,
    action: ExternalAction,
    status: "approved" | "rejected",
  ) => Promise<void>,
): Promise<ExternalAction> {
  if (!action.approvalId || action.status !== "pending_approval") {
    throw new ExternalActionApprovalStateError(
      `External action cannot be resolved from ${action.status}`,
    );
  }
  const approvals = await transaction<ApprovalRow[]>`
    UPDATE external_action_approvals
       SET status = ${status}, resolved_at = now(), resolved_by = ${actorId},
           reason = ${reason}
     WHERE application_id = ${action.applicationId} AND id = ${action.approvalId}
       AND external_action_id = ${action.id} AND status = 'pending'
       AND request_sha256 = ${action.requestSha256}
     RETURNING id
  `;
  if (!approvals[0]) {
    throw new ExternalActionApprovalStateError(
      "External action approval is no longer pending or its digest changed",
    );
  }
  const rows = await transaction<ExternalActionRow[]>`
    UPDATE external_actions
       SET status = ${status},
           approved_request_sha256 = ${status === "approved" ? action.requestSha256 : null}
     WHERE application_id = ${action.applicationId} AND id = ${action.id}
     RETURNING id, company_id, application_id, run_id, approval_id,
               action_type, risk_class, request, idempotency_key,
               request_sha256, status, created_at, trace_id, causation_id,
               correlation_id, provenance, created_by_kind, created_by_id,
               provider_reference
  `;
  const resolved = rows[0];
  if (!resolved)
    throw new Error("External action resolution returned no record");
  const result = mapAction(resolved);
  if (onResolved) await onResolved(transaction, result, status);
  await insertCompanyEvent(transaction, {
    companyId: action.companyId,
    applicationId: action.applicationId,
    runId: action.runId,
    eventType: `external_action.${status}`,
    aggregateType: "external_action",
    aggregateId: action.id,
    idempotencyKey: `${action.idempotencyKey}:${status}`,
    payload: { requestSha256: action.requestSha256, actorId, reason },
  });
  return result;
}

export async function lockExternalActionProposalKey(
  transaction: TransactionSql,
  applicationId: string,
  capability: string,
  idempotencyKey: string,
): Promise<void> {
  await transaction`
    SELECT pg_advisory_xact_lock(hashtextextended(${`external-action:${applicationId}:${capability}:${idempotencyKey}`}, 0))
  `;
}

export async function findExternalActionByIdempotencyKeyInTransaction(
  transaction: Sql | TransactionSql,
  applicationId: string,
  capability: string,
  idempotencyKey: string,
): Promise<ExternalAction | null> {
  const rows = await transaction<ExternalActionRow[]>`
    SELECT id, company_id, application_id, run_id, approval_id,
           action_type, risk_class, request, idempotency_key,
           request_sha256, status, created_at, trace_id, causation_id,
           correlation_id, provenance, created_by_kind, created_by_id,
           provider_reference
      FROM external_actions
     WHERE application_id = ${applicationId}
       AND action_type = ${capability}
       AND idempotency_key = ${idempotencyKey}
  `;
  return rows[0] ? mapAction(rows[0]) : null;
}

function assertMatchingRequestDigest(
  existingRequestSha256: string,
  proposedRequestSha256: string,
): void {
  if (existingRequestSha256 !== proposedRequestSha256)
    throw new ExternalActionConflictError(
      "External-action idempotency key was reused for a different request",
    );
}

export async function proposeExternalActionInTransaction(
  transaction: TransactionSql,
  raw: ExternalAction,
  notBefore: string | null = null,
  guard?: (transaction: TransactionSql) => Promise<void>,
): Promise<ExternalAction> {
  const action = parseCompanyDefinition<ExternalAction>("ExternalAction", raw);
  const nextAttemptAt =
    notBefore && Date.parse(notBefore) > Date.parse(action.createdAt)
      ? notBefore
      : action.createdAt;
  await lockExternalActionProposalKey(
    transaction,
    action.applicationId,
    action.capability,
    action.idempotencyKey,
  );
  const recorded = await findExternalActionByIdempotencyKeyInTransaction(
    transaction,
    action.applicationId,
    action.capability,
    action.idempotencyKey,
  );
  if (recorded) {
    assertMatchingRequestDigest(recorded.requestSha256, action.requestSha256);
    return recorded;
  }
  if (
    action.capability === githubIssueCreateCapability &&
    (action.riskClass !== 3 ||
      action.status !== "pending_approval" ||
      action.approvalId === null ||
      guard === undefined)
  )
    throw new ExternalActionApprovalStateError(
      "GitHub issue proposals require risk class 3 and a guarded pending approval",
    );
  if (
    !(await listingPublicationAdmission(transaction as unknown as Sql, action))
  )
    throw new ExternalActionApprovalStateError(
      "Listing publication is held by an unbound intent plan or another active measurement window",
    );
  if (guard) await guard(transaction);

  const rows = await transaction<ExternalActionRow[]>`
    INSERT INTO external_actions (
      application_id, id, company_id, run_id, approval_id, action_type,
      risk_class, request, idempotency_key, request_sha256, status,
      approved_request_sha256, created_at, trace_id, causation_id, correlation_id, provenance,
      created_by_kind, created_by_id, provider_reference, next_attempt_at
    ) VALUES (
      ${action.applicationId}, ${action.id}, ${action.companyId}, ${action.runId},
      NULL, ${action.capability}, ${action.riskClass},
      ${transaction.json(action.request)}, ${action.idempotencyKey},
      ${action.requestSha256}, ${action.status},
      ${action.status === "approved" ? action.requestSha256 : null}, ${action.createdAt},
      ${action.traceId}, ${action.causationId}, ${action.correlationId},
      ${transaction.json(action.provenance)}, ${action.createdBy.kind},
      ${action.createdBy.id}, ${action.providerReference}, ${nextAttemptAt}
    )
    ON CONFLICT (application_id, action_type, idempotency_key) DO NOTHING
    RETURNING id, company_id, application_id, run_id, approval_id,
              action_type, risk_class, request, idempotency_key,
              request_sha256, status, created_at, trace_id, causation_id,
              correlation_id, provenance, created_by_kind, created_by_id,
              provider_reference
  `;
  let stored = rows[0];
  if (!stored) {
    const winner = await findExternalActionByIdempotencyKeyInTransaction(
      transaction,
      action.applicationId,
      action.capability,
      action.idempotencyKey,
    );
    if (!winner)
      throw new Error(
        "External action conflicted on its idempotency key without a stored record",
      );
    assertMatchingRequestDigest(winner.requestSha256, action.requestSha256);
    return winner;
  }

  if (action.approvalId) {
    await transaction`
      INSERT INTO external_action_approvals (
        application_id, id, external_action_id, request_sha256
      ) VALUES (
        ${action.applicationId}, ${action.approvalId}, ${action.id},
        ${action.requestSha256}
      )
    `;
    const updated = await transaction<ExternalActionRow[]>`
      UPDATE external_actions SET approval_id = ${action.approvalId}
       WHERE application_id = ${action.applicationId} AND id = ${action.id}
      RETURNING id, company_id, application_id, run_id, approval_id,
                action_type, risk_class, request, idempotency_key,
                request_sha256, status, created_at, trace_id, causation_id,
                correlation_id, provenance, created_by_kind, created_by_id,
                provider_reference
    `;
    stored = updated[0];
    if (!stored)
      throw new Error("External action approval update returned no record");
  }

  await insertCompanyEvent(transaction, {
    companyId: action.companyId,
    applicationId: action.applicationId,
    runId: action.runId,
    eventType: "external_action.proposed",
    aggregateType: "external_action",
    aggregateId: action.id,
    idempotencyKey: action.idempotencyKey,
    payload: {
      capability: action.capability,
      riskClass: action.riskClass,
      requestSha256: action.requestSha256,
      status: action.status,
      nextAttemptAt,
    },
    occurredAt: action.createdAt,
  });
  if (action.status === "approved") {
    await insertCompanyEvent(transaction, {
      companyId: action.companyId,
      applicationId: action.applicationId,
      runId: action.runId,
      eventType: "external_action.approved",
      aggregateType: "external_action",
      aggregateId: action.id,
      idempotencyKey: `${action.idempotencyKey}:automatic-approval`,
      payload: {
        requestSha256: action.requestSha256,
        reason: "risk_class_zero",
      },
      occurredAt: action.createdAt,
    });
  }
  return mapAction(stored);
}

export class PostgresExternalActionStore {
  /** Human-authorized new dispatch, not a claim that the uncertain attempt failed. */
  async authorizeGooglePlayRecovery(raw: {
    applicationId: string;
    actionId: string;
    expectedRequestSha256: string;
    expectedAttempt: number;
    requestId: string;
    actor: { kind: "human" | "service"; id: string };
  }): Promise<ExternalAction> {
    const input = z
      .object({
        applicationId: z.uuid(),
        actionId: z.uuid(),
        expectedRequestSha256: z.string().regex(/^[a-f0-9]{64}$/),
        expectedAttempt: z.number().int().positive(),
        requestId: z.uuid(),
        actor: z
          .object({
            kind: z.literal("human"),
            id: z.string().trim().min(1).max(200),
          })
          .strict(),
      })
      .strict()
      .parse(raw);
    return this.sql.begin(async (tx) => {
      // Hold controls stable until the held action is authorized. Kill release
      // is a separate existing human command, never an implicit side effect.
      const [control] = await tx<
        {
          company_id: string;
          status: string;
          external_actions_enabled: boolean;
          publishing_enabled: boolean;
        }[]
      >`
        SELECT app.company_id, app.status, controls.external_actions_enabled, controls.publishing_enabled
          FROM applications app JOIN application_controls controls ON controls.application_id = app.id
         WHERE app.id = ${input.applicationId} FOR SHARE OF app, controls`;
      if (!control)
        throw new ExternalActionNotFoundError("Application controls not found");
      const [row] = await tx<
        (ExternalActionRow & { approved_request_sha256: string | null })[]
      >`
        SELECT * FROM external_actions WHERE application_id = ${input.applicationId}
          AND id = ${input.actionId} FOR UPDATE`;
      if (!row)
        throw new ExternalActionNotFoundError("External action not found");
      const action = mapAction(row);
      const parsed = GooglePlayPublicationActionRequestSchema.safeParse(
        action.request,
      );
      if (
        action.capability !== googlePlayListingPublicationCapability ||
        action.companyId !== control.company_id ||
        !parsed.success ||
        parsed.data.proposal.applicationId !== input.applicationId ||
        parsed.data.packageName !== parsed.data.proposal.externalAppId ||
        canonicalSha256(parsed.data.proposal.targetContent) !==
          parsed.data.proposal.targetContentSha256 ||
        canonicalSha256(parsed.data.previewDiff) !==
          canonicalSha256(parsed.data.proposal.diff) ||
        canonicalSha256(action.request) !== action.requestSha256 ||
        action.requestSha256 !== input.expectedRequestSha256
      )
        throw new ExternalActionApprovalStateError(
          "Recovery requires the exact scoped approved Google Play request",
        );
      // An explicit human decision may authorize a later observed attempt, but
      // neither its nonce nor the consumed attempt's authorization can be reused.
      const receipts = await tx<{ payload: unknown }[]>`
        SELECT payload FROM company_events WHERE application_id = ${input.applicationId}
          AND aggregate_id = ${input.actionId} AND event_type = 'external_action.recovery_authorized'
          AND (payload->>'requestId' = ${input.requestId}
            OR payload->>'previousAttempt' = ${String(input.expectedAttempt)})`;
      const payload = {
        requestId: input.requestId,
        requestSha256: input.expectedRequestSha256,
        previousAttempt: input.expectedAttempt,
        previousOutcome: "unknown",
        authorizedAdditionalCommitAttempts: 1,
        actor: input.actor,
      };
      if (receipts.length) {
        if (
          receipts.length !== 1 ||
          canonicalSha256(receipts[0]?.payload) !== canonicalSha256(payload)
        )
          throw new ExternalActionConflictError(
            "This action already has a different recovery authorization",
          );
        return action;
      }
      const [approval] = await tx<{ status: string; request_sha256: string }[]>`
        SELECT status, request_sha256 FROM external_action_approvals
         WHERE application_id = ${input.applicationId} AND id = ${action.approvalId}
           AND external_action_id = ${input.actionId} FOR SHARE`;
      const [kill] = await tx<{ killed: boolean }[]>`
        SELECT killed FROM capability_autonomy_kill_controls
         WHERE application_id = ${input.applicationId} AND capability = ${action.capability} FOR SHARE`;
      const [stop] = await tx<
        { stopped: boolean }[]
      >`SELECT stopped FROM platform_emergency_stop WHERE singleton`;
      const [other] = await tx<{ id: string }[]>`
        SELECT id FROM external_actions WHERE application_id = ${input.applicationId}
         AND action_type = ${action.capability} AND id <> ${input.actionId}
         AND status IN ('approved','executing','reconciling') LIMIT 1`;
      if (
        control.status !== "active" ||
        !control.external_actions_enabled ||
        !control.publishing_enabled ||
        action.status !== "reconciling" ||
        row.execution_lease_id ||
        row.execution_attempt_count !== input.expectedAttempt ||
        approval?.status !== "approved" ||
        approval.request_sha256 !== action.requestSha256 ||
        row.approved_request_sha256 !== action.requestSha256 ||
        !kill?.killed ||
        !stop ||
        stop.stopped ||
        other
      )
        throw new ExternalActionApprovalStateError(
          "Recovery requires a held uncertain action, unchanged approval, enabled controls and no conflicting work",
        );
      const [updated] = await tx<ExternalActionRow[]>`
        UPDATE external_actions SET status = 'approved', next_attempt_at = now(), completed_at = NULL
         WHERE application_id = ${input.applicationId} AND id = ${input.actionId}
         RETURNING *`;
      if (!updated) throw new Error("Recovery update returned no action");
      await insertCompanyEvent(tx, {
        companyId: action.companyId,
        applicationId: action.applicationId,
        runId: action.runId,
        eventType: "external_action.recovery_authorized",
        aggregateType: "external_action",
        aggregateId: action.id,
        idempotencyKey: `${action.id}:recovery:${input.requestId}`,
        payload,
      });
      return mapAction(updated);
    });
  }
  constructor(private readonly sql: Sql) {}

  async get(applicationId: string, id: string): Promise<ExternalAction | null> {
    return readExternalAction(this.sql, applicationId, id);
  }

  async autonomyPreviewCandidates(
    applicationId: string,
    capability: string,
    limit = 20,
  ): Promise<ExternalActionAutonomyCandidate[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new RangeError("Invalid action preview candidate limit");
    const rows = await this.sql<{ id: string; request_sha256: string }[]>`
      SELECT ea.id, ea.request_sha256 FROM external_actions ea
      JOIN applications app ON app.id = ea.application_id AND app.company_id = ea.company_id
      WHERE ea.application_id = ${applicationId} AND ea.action_type = ${capability}
      ORDER BY ea.created_at DESC, ea.id LIMIT ${limit}`;
    return rows.map((row) =>
      ExternalActionAutonomyCandidateSchema.parse({
        id: row.id,
        requestSha256: row.request_sha256,
      }),
    );
  }

  async propose(
    raw: ExternalAction,
    notBefore: string | null = null,
    /**
     * Runs inside this transaction, before the row is written, so a caller's
     * precondition cannot be invalidated between its check and the insert
     * committing. Throwing refuses the proposal. A proposal that replays a
     * committed row does not evaluate it: the row is the caller's result, and
     * the precondition it was proposed under has already been consumed.
     */
    guard?: (transaction: Sql) => Promise<void>,
  ): Promise<ExternalAction> {
    try {
      return await this.sql.begin(async (rawTransaction) => {
        return proposeExternalActionInTransaction(
          rawTransaction,
          raw,
          notBefore,
          guard
            ? (transaction) => guard(transaction as unknown as Sql)
            : undefined,
        );
      });
    } catch (error) {
      if (
        isDatabaseError(error, "23505") &&
        error.constraint_name ===
          "google_play_publication_one_active_per_application"
      )
        throw new ExternalActionConflictError(
          "Another Google Play publication is active or uncertain in this application",
        );
      if (
        isDatabaseError(error, "23505") &&
        error.constraint_name === "payload_publication_one_open_per_document"
      ) {
        throw new ExternalActionConflictError(
          "A publication action for this Payload document is already unresolved",
        );
      }
      throw error;
    }
  }

  async findByIdempotencyKey(
    applicationId: string,
    actionType: string,
    idempotencyKey: string,
  ): Promise<ExternalAction | null> {
    return findExternalActionByIdempotencyKeyInTransaction(
      this.sql,
      applicationId,
      actionType,
      idempotencyKey,
    );
  }

  async list(applicationId: string): Promise<readonly ExternalAction[]> {
    const rows = await this.sql<ExternalActionRow[]>`
      SELECT id, company_id, application_id, run_id, approval_id, action_type,
             risk_class, request, idempotency_key, request_sha256, status,
             created_at, trace_id, causation_id, correlation_id, provenance,
             created_by_kind, created_by_id, provider_reference
        FROM external_actions
       WHERE application_id = ${applicationId}
       ORDER BY created_at DESC, id
    `;
    return rows.map(mapAction);
  }

  async claimNextApproved(
    capabilities: readonly string[],
    leaseDurationMs = 60_000,
    shutdownSafeCapabilities: readonly string[] = [],
  ): Promise<ExternalActionClaim | null> {
    if (capabilities.length === 0) return null;
    const leaseId = randomUUID();
    const leaseExpiresAt = new Date(Date.now() + leaseDurationMs).toISOString();
    const rows = await this.sql.begin(async (rawTx) => {
      const tx = rawTx as unknown as Sql;
      const selection = tx`
        SELECT ea.application_id, ea.id, ea.action_type
          FROM external_actions ea
          JOIN applications app ON app.id = ea.application_id
          JOIN application_controls controls ON controls.application_id = ea.application_id
          CROSS JOIN LATERAL (
            SELECT ea.action_type = ANY(${[...shutdownSafeCapabilities]}::text[]) AS shutdown_safe
          ) safety
         WHERE ea.status = 'approved'
           AND ea.approved_request_sha256 = ea.request_sha256
           AND ea.next_attempt_at <= now()
           AND (
             (app.status = 'active' AND controls.external_actions_enabled)
             OR safety.shutdown_safe
           )
           -- Missing singleton state fails closed. Only registered shutdown
           -- actions may still stop remote delivery during a platform stop.
           AND (
             safety.shutdown_safe
             OR EXISTS (
               SELECT 1 FROM platform_emergency_stop stop
                WHERE stop.singleton AND NOT stop.stopped
             )
           )
           -- A committed kill holds even previously approved work. Registered
           -- shutdown-safe actions can still stop external delivery.
           AND (
             safety.shutdown_safe
             OR NOT EXISTS (
               SELECT 1 FROM capability_autonomy_kill_controls kill
                WHERE kill.application_id = ea.application_id
                  AND kill.capability = ea.action_type
                  AND kill.killed
             )
           )
           AND ea.action_type = ANY(${[...capabilities]}::text[])
           AND (ea.action_type <> ${googlePlayListingPublicationCapability}
             OR ${listingPublicationAllowed(tx, true)})
      `;
      const [candidate] = await tx<
        Array<{ application_id: string; id: string; action_type: string }>
      >`
        ${selection} ORDER BY ea.next_attempt_at, ea.created_at, ea.id FOR UPDATE OF ea SKIP LOCKED LIMIT 1
      `;
      if (!candidate) return [];
      if (candidate.action_type === googlePlayListingPublicationCapability) {
        // Acquire separately before the dispatch statement's fresh MVCC snapshot.
        // Never wait while holding an action row: approvals take the same app lock.
        const [lock] = await tx<Array<{ acquired: boolean }>>`
          SELECT pg_try_advisory_xact_lock(hashtextextended(${`${candidate.application_id}:listing-measurement`}, 0)) AS acquired
        `;
        if (!lock?.acquired) return [];
      }
      return tx<ExternalActionRow[]>`
        WITH candidate AS (
          ${selection}
          AND ea.application_id = ${candidate.application_id} AND ea.id = ${candidate.id}
          ORDER BY ea.next_attempt_at, ea.created_at, ea.id
          FOR UPDATE OF ea SKIP LOCKED LIMIT 1
        )
      UPDATE external_actions ea
         SET status = 'executing', execution_lease_id = ${leaseId},
             execution_lease_expires_at = ${leaseExpiresAt},
             execution_attempt_count = execution_attempt_count + 1,
             last_error_code = NULL
        FROM candidate
       WHERE ea.application_id = candidate.application_id AND ea.id = candidate.id
      RETURNING ea.id, ea.company_id, ea.application_id, ea.run_id,
                ea.approval_id, ea.action_type, ea.risk_class, ea.request,
                ea.idempotency_key, ea.request_sha256, ea.status, ea.created_at,
                ea.trace_id, ea.causation_id, ea.correlation_id, ea.provenance,
                ea.created_by_kind, ea.created_by_id, ea.provider_reference,
                ea.response, ea.execution_lease_id, ea.execution_attempt_count
      `;
    });
    const row = rows[0];
    if (!row?.execution_lease_id || row.execution_attempt_count === undefined)
      return null;
    return {
      action: mapAction(row),
      leaseId: row.execution_lease_id,
      attempt: row.execution_attempt_count,
    };
  }

  async succeed(
    claim: ExternalActionClaim,
    result: ExternalActionExecutionResult,
  ): Promise<ExternalAction> {
    return this.finishClaim(claim, "succeeded", {
      response: result.response,
      providerReference: result.providerReference,
    });
  }

  async retry(
    claim: ExternalActionClaim,
    errorCode: string,
    delayMs: number,
  ): Promise<ExternalAction> {
    return this.finishClaim(claim, "approved", {
      errorCode,
      nextAttemptAt: new Date(Date.now() + Math.max(delayMs, 0)).toISOString(),
    });
  }

  async reconcile(
    claim: ExternalActionClaim,
    errorCode: string,
  ): Promise<ExternalAction> {
    return this.finishClaim(claim, "reconciling", { errorCode });
  }

  async failExecution(
    claim: ExternalActionClaim,
    errorCode: string,
  ): Promise<ExternalAction> {
    return this.finishClaim(claim, "failed", { errorCode });
  }

  async recoverExpiredLeases(
    reconciliationSafeCapabilities: readonly string[] = [],
  ): Promise<number> {
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const rows = await transaction<
        Array<{
          id: string;
          company_id: string;
          application_id: string;
          run_id: string | null;
          action_type: string;
          execution_attempt_count: number;
        }>
      >`
        UPDATE external_actions
           SET status = CASE
                 WHEN action_type = ANY(${[...reconciliationSafeCapabilities]}::text[])
                   THEN 'approved'
                 ELSE 'reconciling'
               END,
               next_attempt_at = CASE
                 WHEN action_type = ANY(${[...reconciliationSafeCapabilities]}::text[])
                   THEN now()
                 ELSE next_attempt_at
               END,
               execution_lease_id = NULL,
               execution_lease_expires_at = NULL,
               last_error_code = 'execution_lease_expired'
         WHERE status = 'executing' AND execution_lease_expires_at <= now()
        RETURNING id, company_id, application_id, run_id, action_type,
                  execution_attempt_count
      `;
      for (const row of rows) {
        await insertCompanyEvent(transaction, {
          companyId: row.company_id,
          applicationId: row.application_id,
          runId: row.run_id,
          eventType: reconciliationSafeCapabilities.includes(row.action_type)
            ? "external_action.retry_scheduled"
            : "external_action.reconciling",
          aggregateType: "external_action",
          aggregateId: row.id,
          idempotencyKey: `${row.id}:expired-lease:${String(row.execution_attempt_count)}`,
          payload: {
            attempt: row.execution_attempt_count,
            errorCode: "execution_lease_expired",
          },
        });
      }
      return rows.length;
    });
  }

  async pendingApprovals(
    applicationId: string,
  ): Promise<readonly ExternalActionApproval[]> {
    const rows = await this.sql<ApprovalRow[]>`
      SELECT id, application_id, external_action_id, request_sha256, status,
             requested_at, resolved_at, resolved_by, reason
        FROM external_action_approvals
       WHERE application_id = ${applicationId} AND status = 'pending'
       ORDER BY requested_at, id
    `;
    return rows.map(mapApproval);
  }

  async resolve(
    applicationId: string,
    actionId: string,
    status: "approved" | "rejected",
    actorId: string,
    reason: string | null,
    onResolved?: (
      transaction: TransactionSql,
      action: ExternalAction,
      status: "approved" | "rejected",
    ) => Promise<void>,
    /**
     * Trusted internal callback; never derived from HTTP input. Runs after an
     * unlocked preload and before this resolver's action-row lock, so ordered
     * policy and intent locks must be acquired here. It is a read-only guard,
     * not an action writer; its mapped action graph is deeply frozen at
     * runtime and typed read-only. Throwing rolls back the resolution transaction.
     * Required for GitHub issue approvals and invoked for rejections too; on
     * rejection, callers must not impose current approval-authority policy,
     * and rejection remains available when the stored request digest is stale.
     * The action row lock and update belong to this resolver; `onResolved`
     * remains the post-update callback inside the same transaction.
     */
    beforeResolve?: (
      transaction: TransactionSql,
      action: Readonly<ExternalAction>,
      status: "approved" | "rejected",
    ) => Promise<void>,
  ): Promise<ExternalAction> {
    return this.sql
      .begin(async (rawTransaction) => {
        const transaction = rawTransaction;
        const loaded = await readExternalAction(
          transaction,
          applicationId,
          actionId,
        );
        if (
          status === "approved" &&
          loaded &&
          !(await listingPublicationAdmission(
            transaction as unknown as Sql,
            loaded,
          ))
        )
          throw new ExternalActionApprovalStateError(
            "Listing publication is held by an unbound intent plan or another active measurement window",
          );
        const preloaded = loaded
          ? freezeExternalActionSnapshot(loaded)
          : undefined;
        const preloadedSnapshotSha256 = preloaded
          ? canonicalSha256(preloaded)
          : undefined;
        if (beforeResolve) {
          if (!preloaded)
            throw new ExternalActionNotFoundError("External action not found");
          if (status === "approved") assertResolutionRequestDigest(preloaded);
          await beforeResolve(transaction, preloaded, status);
        }

        const rows = await transaction<ExternalActionRow[]>`
        SELECT id, company_id, application_id, run_id, approval_id, action_type,
               risk_class, request, idempotency_key, request_sha256, status,
               created_at, trace_id, causation_id, correlation_id, provenance,
               created_by_kind, created_by_id, provider_reference
          FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${actionId}
         FOR UPDATE
      `;
        const locked = rows[0];
        if (!locked)
          throw new ExternalActionNotFoundError("External action not found");
        const action = mapAction(locked);
        if (preloadedSnapshotSha256) {
          assertUnchangedResolutionAction(preloadedSnapshotSha256, action);
          // Recheck semantics on the locked row as defense in depth; the full
          // snapshot comparison separately enforces that the guarded row stayed unchanged.
          if (status === "approved") assertResolutionRequestDigest(action);
        }
        if (
          status === "approved" &&
          action.capability === githubIssueCreateCapability &&
          !beforeResolve
        ) {
          throw new ExternalActionApprovalStateError(
            "GitHub issue approval requires a pre-resolution guard",
          );
        }
        if (!action.approvalId || action.status !== "pending_approval") {
          throw new ExternalActionApprovalStateError(
            `External action cannot be resolved from ${action.status}`,
          );
        }
        const resolved = await resolveExternalActionApprovalInTransaction(
          transaction,
          action,
          status,
          actorId,
          reason,
          onResolved
            ? (sameTransaction, resolvedAction, resolvedStatus) =>
                onResolved(sameTransaction, resolvedAction, resolvedStatus)
            : undefined,
        );
        return resolved;
      })
      .catch((error: unknown) => {
        if (
          isDatabaseError(error, "23505") &&
          error.constraint_name ===
            "google_play_publication_one_active_per_application"
        )
          throw new ExternalActionConflictError(
            "Another Google Play publication is active or uncertain in this application",
          );
        throw error;
      });
  }

  private async finishClaim(
    claim: ExternalActionClaim,
    status: "approved" | "succeeded" | "failed" | "reconciling",
    changes: {
      response?: unknown;
      providerReference?: string | null;
      errorCode?: string;
      nextAttemptAt?: string;
    },
  ): Promise<ExternalAction> {
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const rows = await transaction<ExternalActionRow[]>`
        UPDATE external_actions
           SET status = ${status},
               response = ${changes.response === undefined ? null : transaction.json(changes.response)},
               provider_reference = ${changes.providerReference ?? null},
               last_error_code = ${changes.errorCode ?? null},
               next_attempt_at = ${changes.nextAttemptAt ?? new Date().toISOString()},
               completed_at = CASE WHEN ${status} IN ('succeeded', 'failed') THEN now() ELSE NULL END,
               execution_lease_id = NULL, execution_lease_expires_at = NULL
         WHERE application_id = ${claim.action.applicationId}
           AND id = ${claim.action.id} AND status = 'executing'
           AND execution_lease_id = ${claim.leaseId}
        RETURNING id, company_id, application_id, run_id, approval_id,
                  action_type, risk_class, request, idempotency_key,
                  request_sha256, status, created_at, trace_id, causation_id,
                  correlation_id, provenance, created_by_kind, created_by_id,
                  provider_reference, response
      `;
      const row = rows[0];
      if (!row)
        throw new ExternalActionApprovalStateError(
          "External action execution lease is stale",
        );
      await insertCompanyEvent(transaction, {
        companyId: row.company_id,
        applicationId: row.application_id,
        runId: row.run_id,
        eventType:
          status === "approved"
            ? "external_action.retry_scheduled"
            : `external_action.${status}`,
        aggregateType: "external_action",
        aggregateId: row.id,
        idempotencyKey: `${row.id}:${status}:${String(claim.attempt)}`,
        payload: {
          attempt: claim.attempt,
          errorCode: changes.errorCode ?? null,
          providerReference: changes.providerReference ?? null,
        },
      });
      return mapAction(row);
    });
  }
}

export async function readExternalAction(
  sql: Sql | TransactionSql,
  applicationId: string,
  id: string,
): Promise<ExternalAction | null> {
  const rows = await sql<ExternalActionRow[]>`
    SELECT ea.* FROM external_actions ea
    JOIN applications app ON app.id = ea.application_id AND app.company_id = ea.company_id
    WHERE ea.application_id = ${applicationId} AND ea.id = ${id}`;
  return rows[0] ? mapAction(rows[0]) : null;
}

function assertResolutionRequestDigest(action: ExternalAction): void {
  try {
    const digest =
      action.capability === githubIssueCreateCapability
        ? gitHubIssueCreateRequestSha256(action.request)
        : canonicalSha256(action.request);
    if (
      digest !== action.requestSha256 ||
      (action.capability === githubIssueCreateCapability &&
        (action.request as { applicationId?: unknown }).applicationId !==
          action.applicationId)
    ) {
      throw new Error("request digest or scope mismatch");
    }
  } catch (error) {
    throw new ExternalActionApprovalStateError(
      "External action request is invalid for approval resolution",
      { cause: error },
    );
  }
}

function assertUnchangedResolutionAction(
  preloadedSnapshotSha256: string,
  locked: ExternalAction,
): void {
  if (preloadedSnapshotSha256 !== canonicalSha256(locked)) {
    throw new ExternalActionApprovalStateError(
      "External action changed during approval resolution",
    );
  }
}

function freezeExternalActionSnapshot(
  action: ExternalAction,
): Readonly<ExternalAction> {
  const visited = new WeakSet<object>();
  const pending: object[] = [action];
  while (pending.length > 0) {
    const value = pending.pop();
    if (!value || visited.has(value)) continue;
    visited.add(value);

    const children = Object.values(value as Record<string, unknown>);
    for (const nested of children) {
      if (nested !== null && typeof nested === "object") {
        pending.push(nested);
      }
    }
    Object.freeze(value);
  }
  return action;
}

function mapAction(row: ExternalActionRow): ExternalAction {
  return parseCompanyDefinition<ExternalAction>("ExternalAction", {
    id: row.id,
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId: row.company_id,
    applicationId: row.application_id,
    createdAt: row.created_at.toISOString(),
    createdBy: { kind: row.created_by_kind, id: row.created_by_id },
    traceId: row.trace_id,
    causationId: row.causation_id,
    correlationId: row.correlation_id,
    provenance: row.provenance,
    runId: row.run_id,
    capability: row.action_type,
    riskClass: row.risk_class,
    status: row.status,
    request: row.request,
    requestSha256: row.request_sha256,
    idempotencyKey: row.idempotency_key,
    approvalId: row.approval_id,
    providerReference: row.provider_reference,
  });
}

function mapApproval(row: ApprovalRow): ExternalActionApproval {
  return {
    id: row.id,
    applicationId: row.application_id,
    externalActionId: row.external_action_id,
    requestSha256: row.request_sha256,
    status: row.status,
    requestedAt: row.requested_at.toISOString(),
    resolvedAt: row.resolved_at?.toISOString() ?? null,
    resolvedBy: row.resolved_by,
    reason: row.reason,
  };
}

function isDatabaseError(
  error: unknown,
  code: string,
): error is { code: string; constraint_name?: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}
