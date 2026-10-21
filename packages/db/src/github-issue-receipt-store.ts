import { randomUUID } from "node:crypto";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  GitHubIssueConfirmedEffectSchema,
  githubIssueCreateAdapterRevision,
  githubIssueCreateCapability,
  type GitHubIssueConfirmedEffect,
} from "@lantern/contracts";
import {
  canonicalJson,
  canonicalSha256,
  gitHubIssueCreateRequestSha256,
  parseGitHubIssueCreateActionRequest,
} from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { z } from "zod";
import { insertCompanyEvent } from "./company-event-store.js";
import { recordEvidenceInTransaction } from "./evidence-store.js";
import { requireTransactionHandle } from "./transaction-handle.js";

export type GitHubIssueReceipt = {
  readonly applicationId: string;
  readonly actionId: string;
  readonly dispatchLeaseId: string;
  readonly requestSha256: string;
  readonly effect: GitHubIssueConfirmedEffect;
  readonly evidenceId: string;
  readonly recordedAt: string;
};

export type GitHubIssueRoadmapReceipt = {
  readonly applicationId: string;
  readonly roadmapItemId: string;
  readonly actionId: string;
  readonly evidenceId: string;
  readonly issueNumber: number;
  readonly repositoryOwner: string;
  readonly repositoryName: string;
  readonly recordedAt: string;
};

export interface GitHubIssueReceiptStore {
  recordConfirmedEffect(input: {
    readonly applicationId: string;
    readonly actionId: string;
    readonly dispatchLeaseId: string;
    readonly effect: unknown;
  }): Promise<GitHubIssueReceipt>;
  get(
    applicationId: string,
    actionId: string,
  ): Promise<GitHubIssueReceipt | null>;
  listForRoadmapItem(
    applicationId: string,
    roadmapItemId: string,
  ): Promise<readonly GitHubIssueRoadmapReceipt[]>;
}

export class GitHubIssueReceiptConflictError extends Error {
  override readonly name = "GitHubIssueReceiptConflictError";
}

export class GitHubIssueReceiptStateError extends Error {
  override readonly name = "GitHubIssueReceiptStateError";
}

type ReceiptRow = {
  application_id: string;
  action_id: string;
  dispatch_lease_id: string;
  request_sha256: string;
  effect: unknown;
  evidence_id: string;
  recorded_at: Date;
};

type RoadmapReceiptRow = ReceiptRow & {
  roadmap_item_id: string;
  binding_id: string;
  company_id: string;
  action_company_id: string;
  action_type: string;
  action_request: unknown;
  action_request_sha256: string;
};

type ApplicationRow = { company_id: string };
type IntentRow = {
  binding_id: string;
  roadmap_item_id: string;
  marker: string;
  active_action_id: string;
  dispatch_started_at: Date | null;
  dispatch_action_id: string | null;
  dispatch_lease_id: string | null;
  dispatch_request_sha256: string | null;
};
type ActionRow = {
  application_id: string;
  company_id: string;
  id: string;
  action_type: string;
  risk_class: number;
  run_id: string | null;
  trace_id: string;
  causation_id: string | null;
  correlation_id: string | null;
  request: unknown;
  request_sha256: string;
  approved_request_sha256: string | null;
  approval_id: string | null;
};

export class PostgresGitHubIssueReceiptStore implements GitHubIssueReceiptStore {
  constructor(private readonly sql: Sql) {}

  async recordConfirmedEffect(input: {
    readonly applicationId: string;
    readonly actionId: string;
    readonly dispatchLeaseId: string;
    readonly effect: unknown;
  }): Promise<GitHubIssueReceipt> {
    const parsedInput = parseReceiptInput(input);
    const applicationId = parsedInput.applicationId;
    const actionId = parsedInput.actionId;
    const dispatchLeaseId = parsedInput.dispatchLeaseId;
    let effect: GitHubIssueConfirmedEffect;
    try {
      effect = GitHubIssueConfirmedEffectSchema.parse(parsedInput.effect);
    } catch {
      throw new GitHubIssueReceiptStateError("Confirmed effect is invalid");
    }

    return this.sql.begin(async (transaction) => {
      requireTransactionHandle(transaction, "recordConfirmedGitHubIssueEffect");
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`github-issue-receipt:${applicationId}:${actionId}`}, 0)
        )
      `;

      const prior = await readReceipt(transaction, applicationId, actionId);
      if (prior) return replay(prior, dispatchLeaseId, effect);

      const [application] = await transaction<ApplicationRow[]>`
        SELECT company_id::text
          FROM applications
         WHERE id = ${applicationId}
      `;
      if (!application)
        throw new GitHubIssueReceiptStateError("Application was not found");

      // Follow intent-before-action lock order used by the dispatch fence.
      const [intent] = await transaction<IntentRow[]>`
        SELECT binding_id::text, roadmap_item_id::text, marker,
               active_action_id::text,
               dispatch_started_at, dispatch_action_id::text,
               dispatch_lease_id::text, dispatch_request_sha256
          FROM github_issue_intents
         WHERE application_id = ${applicationId}
           AND active_action_id = ${actionId}
         FOR SHARE
      `;
      const [action] = await transaction<ActionRow[]>`
        SELECT application_id::text, company_id::text, id::text, action_type,
               risk_class, run_id::text, trace_id::text,
               causation_id::text, correlation_id::text, request,
               request_sha256, approved_request_sha256, approval_id::text
          FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${actionId}
         FOR SHARE
      `;
      if (!intent || !action)
        throw new GitHubIssueReceiptStateError(
          "Confirmed GitHub issue fence was not found",
        );

      const request = parseRequest(action.request);
      const requestSha256 = gitHubIssueCreateRequestSha256(request);
      if (
        action.company_id !== application.company_id ||
        action.action_type !== githubIssueCreateCapability ||
        action.risk_class !== 3 ||
        request.applicationId !== applicationId ||
        requestSha256 !== action.request_sha256 ||
        action.approved_request_sha256 !== requestSha256 ||
        action.approval_id === null
      )
        throw new GitHubIssueReceiptStateError(
          "Action approval or request identity is invalid",
        );

      const [approval] = await transaction<
        Array<{ status: string; request_sha256: string }>
      >`
        SELECT status::text, request_sha256
          FROM external_action_approvals
         WHERE application_id = ${applicationId}
           AND id = ${action.approval_id}
           AND external_action_id = ${actionId}
      `;
      if (
        approval?.status !== "approved" ||
        approval.request_sha256 !== requestSha256
      )
        throw new GitHubIssueReceiptStateError("Action approval is invalid");

      if (
        intent.active_action_id !== actionId ||
        intent.dispatch_action_id !== actionId ||
        intent.dispatch_lease_id !== dispatchLeaseId ||
        intent.dispatch_request_sha256 !== requestSha256 ||
        intent.dispatch_started_at === null ||
        intent.binding_id !== request.content.bindingId ||
        intent.roadmap_item_id !== request.content.roadmapItemId ||
        intent.marker !== request.content.marker
      )
        throw new GitHubIssueReceiptStateError(
          "Dispatch fence identity is invalid",
        );

      assertEffectMatchesRequest(effect, request);
      const nowRows = await transaction<
        Array<{ now: Date }>
      >`SELECT clock_timestamp() AS now`;
      const now = nowRows[0];
      if (!now)
        throw new GitHubIssueReceiptStateError("Database clock is unavailable");
      const recordedAt = now.now;
      const evidenceId = randomUUID();
      const evidenceContent = {
        schemaVersion: "1.0.0",
        kind: "github_issue_confirmed_effect",
        actionId,
        dispatchLeaseId,
        effect,
      };
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: evidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId: application.company_id,
        applicationId,
        createdAt: recordedAt.toISOString(),
        createdBy: { kind: "service", id: "github-issue-receipt-store" },
        traceId: action.trace_id,
        causationId: action.id,
        correlationId: action.correlation_id,
        provenance: [
          {
            kind: "tool",
            source: "github",
            observedAt: recordedAt.toISOString(),
            contentSha256: requestSha256,
            revision: githubIssueCreateAdapterRevision,
          },
        ],
        source: "github:issue_confirmed_effect",
        observedAt: recordedAt.toISOString(),
        content: evidenceContent,
        contentSha256: canonicalSha256(evidenceContent),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      });
      await recordEvidenceInTransaction(transaction, evidence);
      const effectSha256 = canonicalSha256(effect);
      const rows = await transaction<ReceiptRow[]>`
        INSERT INTO github_issue_receipts (
          application_id, action_id, company_id, binding_id, roadmap_item_id,
          dispatch_lease_id, request_sha256, evidence_id, effect, recorded_at
        ) VALUES (
          ${applicationId}, ${actionId}, ${application.company_id},
          ${intent.binding_id}, ${intent.roadmap_item_id}, ${dispatchLeaseId},
          ${requestSha256}, ${evidenceId}, ${transaction.json(effect)}, ${recordedAt}
        )
        RETURNING application_id::text, action_id::text, dispatch_lease_id::text,
                  request_sha256, effect, evidence_id::text, recorded_at
      `;
      await insertCompanyEvent(transaction, {
        companyId: application.company_id,
        applicationId,
        runId: await validRunId(
          transaction,
          applicationId,
          application.company_id,
          action.run_id,
        ),
        eventType: "github_issue.confirmed_effect_recorded",
        aggregateType: "external_action",
        aggregateId: actionId,
        idempotencyKey: actionId,
        payload: {
          actionId,
          dispatchLeaseId,
          requestSha256,
          effectSha256,
          evidenceId,
        },
        occurredAt: recordedAt.toISOString(),
      });
      const stored = rows[0];
      if (!stored)
        throw new GitHubIssueReceiptStateError(
          "Receipt insert returned no record",
        );
      return mapReceipt(stored);
    });
  }

  async get(
    rawApplicationId: string,
    rawActionId: string,
  ): Promise<GitHubIssueReceipt | null> {
    const applicationId = parseReceiptUuid(rawApplicationId, "applicationId");
    const actionId = parseReceiptUuid(rawActionId, "actionId");
    const row = await readReceipt(this.sql, applicationId, actionId);
    return row ? mapReceipt(row) : null;
  }

  async listForRoadmapItem(
    rawApplicationId: string,
    rawRoadmapItemId: string,
  ): Promise<readonly GitHubIssueRoadmapReceipt[]> {
    const applicationId = parseReceiptUuid(rawApplicationId, "applicationId");
    const roadmapItemId = parseReceiptUuid(rawRoadmapItemId, "roadmapItemId");
    const rows = await this.sql<RoadmapReceiptRow[]>`
      SELECT
        receipt.application_id::text AS application_id,
        receipt.action_id::text AS action_id,
        receipt.dispatch_lease_id::text AS dispatch_lease_id,
        receipt.request_sha256,
        receipt.effect,
        receipt.evidence_id::text AS evidence_id,
        receipt.recorded_at,
        receipt.roadmap_item_id::text AS roadmap_item_id,
        receipt.binding_id::text AS binding_id,
        app.company_id::text AS company_id,
        action.company_id::text AS action_company_id,
        action.action_type,
        action.request AS action_request,
        action.request_sha256 AS action_request_sha256
      FROM github_issue_receipts receipt
      JOIN applications app
        ON app.id = receipt.application_id
      JOIN external_actions action
        ON action.application_id = receipt.application_id
        AND action.id = receipt.action_id
        AND action.company_id = app.company_id
      WHERE receipt.application_id = ${applicationId}
        AND receipt.roadmap_item_id = ${roadmapItemId}
      ORDER BY receipt.recorded_at DESC, receipt.action_id DESC
      LIMIT 20
    `;
    return rows.map((row) =>
      mapRoadmapReceipt(row, applicationId, roadmapItemId),
    );
  }
}

const receiptInputFields = [
  "applicationId",
  "actionId",
  "dispatchLeaseId",
  "effect",
] as const;

type ParsedReceiptInput = {
  readonly applicationId: string;
  readonly actionId: string;
  readonly dispatchLeaseId: string;
  readonly effect: unknown;
};

function parseReceiptInput(rawInput: unknown): ParsedReceiptInput {
  try {
    if (
      typeof rawInput !== "object" ||
      rawInput === null ||
      Array.isArray(rawInput) ||
      Object.getPrototypeOf(rawInput) !== Object.prototype
    )
      throw new GitHubIssueReceiptStateError("Receipt input is invalid");

    const keys = Reflect.ownKeys(rawInput);
    if (
      keys.length !== receiptInputFields.length ||
      keys.some(
        (key) =>
          typeof key !== "string" ||
          !receiptInputFields.includes(
            key as (typeof receiptInputFields)[number],
          ),
      )
    )
      throw new GitHubIssueReceiptStateError(
        "Receipt input contains unsupported fields",
      );

    const descriptors = Object.getOwnPropertyDescriptors(rawInput);
    if (
      receiptInputFields.some((field) => {
        const descriptor = descriptors[field];
        return (
          !descriptor ||
          !descriptor.enumerable ||
          !("value" in descriptor) ||
          descriptor.get !== undefined ||
          descriptor.set !== undefined
        );
      })
    )
      throw new GitHubIssueReceiptStateError("Receipt input is invalid");

    const values = Object.fromEntries(
      receiptInputFields.map((field) => [field, descriptors[field]?.value]),
    ) as Record<(typeof receiptInputFields)[number], unknown>;
    return {
      applicationId: parseReceiptUuid(values.applicationId, "applicationId"),
      actionId: parseReceiptUuid(values.actionId, "actionId"),
      dispatchLeaseId: parseReceiptUuid(
        values.dispatchLeaseId,
        "dispatchLeaseId",
      ),
      effect: values.effect,
    };
  } catch (error) {
    if (error instanceof GitHubIssueReceiptStateError) throw error;
    throw new GitHubIssueReceiptStateError("Receipt input is invalid");
  }
}

function parseReceiptUuid(value: unknown, field: string): string {
  try {
    return z.uuid().parse(value).toLowerCase();
  } catch {
    throw new GitHubIssueReceiptStateError(`${field} is invalid`);
  }
}

function parseRequest(raw: unknown) {
  try {
    return parseGitHubIssueCreateActionRequest(raw);
  } catch {
    throw new GitHubIssueReceiptStateError("Action request is invalid");
  }
}

function assertEffectMatchesRequest(
  effect: GitHubIssueConfirmedEffect,
  request: ReturnType<typeof parseGitHubIssueCreateActionRequest>,
): void {
  if (
    effect.applicationId !== request.applicationId ||
    effect.bindingId !== request.content.bindingId ||
    effect.roadmapItemId !== request.content.roadmapItemId ||
    canonicalJson(effect.repositoryIdentity) !==
      canonicalJson(request.repository.repositoryIdentity) ||
    effect.requestSha256 !== gitHubIssueCreateRequestSha256(request) ||
    effect.contentSha256 !== request.content.contentSha256
  )
    throw new GitHubIssueReceiptStateError(
      "Confirmed effect does not match the approved request",
    );
}

async function validRunId(
  sql: Sql | TransactionSql,
  applicationId: string,
  companyId: string,
  runId: string | null,
): Promise<string | null> {
  if (!runId) return null;
  const rows = await sql<Array<{ id: string }>>`
    SELECT id::text
      FROM agent_runs
     WHERE application_id = ${applicationId}
       AND company_id = ${companyId}
       AND id = ${runId}
  `;
  return rows[0]?.id ?? null;
}

async function readReceipt(
  sql: Sql | TransactionSql,
  applicationId: string,
  actionId: string,
): Promise<ReceiptRow | null> {
  const rows = await sql<ReceiptRow[]>`
    SELECT application_id::text, action_id::text, dispatch_lease_id::text,
           request_sha256, effect, evidence_id::text, recorded_at
      FROM github_issue_receipts
     WHERE application_id = ${applicationId} AND action_id = ${actionId}
  `;
  return rows[0] ?? null;
}

function replay(
  row: ReceiptRow,
  dispatchLeaseId: string,
  effect: GitHubIssueConfirmedEffect,
): GitHubIssueReceipt {
  const storedEffect = parseStoredEffect(row.effect);
  if (
    row.dispatch_lease_id !== dispatchLeaseId ||
    canonicalJson(storedEffect) !== canonicalJson(effect)
  )
    throw new GitHubIssueReceiptConflictError(
      "A different confirmed effect is already recorded",
    );
  return mapReceipt(row, storedEffect);
}

function mapReceipt(
  row: ReceiptRow,
  effect = parseStoredEffect(row.effect),
): GitHubIssueReceipt {
  return {
    applicationId: row.application_id,
    actionId: row.action_id,
    dispatchLeaseId: row.dispatch_lease_id,
    requestSha256: row.request_sha256,
    effect,
    evidenceId: row.evidence_id,
    recordedAt: row.recorded_at.toISOString(),
  };
}

function mapRoadmapReceipt(
  row: RoadmapReceiptRow,
  applicationId: string,
  roadmapItemId: string,
): GitHubIssueRoadmapReceipt {
  const receipt = mapReceipt(row);
  const request = parseRequest(row.action_request);
  const requestSha256 = gitHubIssueCreateRequestSha256(request);
  assertEffectMatchesRequest(receipt.effect, request);
  if (
    row.application_id !== applicationId ||
    row.roadmap_item_id !== roadmapItemId ||
    row.action_company_id !== row.company_id ||
    row.action_type !== githubIssueCreateCapability ||
    receipt.effect.applicationId !== applicationId ||
    receipt.effect.roadmapItemId !== roadmapItemId ||
    receipt.effect.bindingId !== row.binding_id ||
    request.applicationId !== applicationId ||
    request.content.roadmapItemId !== roadmapItemId ||
    request.content.bindingId !== row.binding_id ||
    receipt.requestSha256 !== requestSha256 ||
    row.action_request_sha256 !== requestSha256
  ) {
    throw new GitHubIssueReceiptStateError(
      "Stored GitHub issue receipt does not match its canonical action",
    );
  }
  return {
    applicationId,
    roadmapItemId,
    actionId: receipt.actionId,
    evidenceId: receipt.evidenceId,
    issueNumber: receipt.effect.issueNumber,
    repositoryOwner: request.repository.owner,
    repositoryName: request.repository.name,
    recordedAt: receipt.recordedAt,
  };
}

function parseStoredEffect(rawEffect: unknown): GitHubIssueConfirmedEffect {
  try {
    return GitHubIssueConfirmedEffectSchema.parse(rawEffect);
  } catch {
    throw new GitHubIssueReceiptStateError(
      "Stored confirmed effect is invalid",
    );
  }
}
