import type { CollectionCursor, Evidence } from "@lantern/company-model";
import type { Sql, TransactionSql } from "postgres";
import { recordEvidenceInTransaction } from "./evidence-store.js";
import { PostgresMeasurementStore } from "./measurement-store.js";

export type RepositoryCiItemType =
  "issue" | "pull_request" | "review" | "check_run";

export type RepositoryBinding = {
  id: string;
  companyId: string;
  applicationId: string;
  provider: string;
  connectionId: string;
  repositoryIdentity: string;
  repositoryId: string;
  owner: string;
  name: string;
  allowedBaseBranches: readonly string[];
  allowedWorkflows: readonly string[];
  issueProject: string | null;
  capabilities: readonly string[];
  enabled: boolean;
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
};

export type RepositoryBindingPolicy = Pick<
  RepositoryBinding,
  "owner" | "name" | "allowedBaseBranches" | "allowedWorkflows" | "issueProject"
>;

/** Ledger key: request id plus the canonical digest of what it asked for. */
export type RepositoryBindingMutationRequest = {
  applicationId: string;
  requestId: string;
  requestSha256: string;
  actorId: string;
};

/**
 * Policy gate run only for a request id the ledger has not seen, under its
 * advisory lock: a same-content retry replays even if the gate would now
 * reject, and a reused id with different content still fails closed. It
 * receives the mutation's transaction and must read through it: a second
 * pool connection taken while this one is held can exhaust the pool.
 */
export type RepositoryBindingPrecondition = (transaction: Sql) => Promise<void>;

export type RepositoryBindingMutationResult = {
  binding: RepositoryBinding;
  replayed: boolean;
};

export type RepositoryBindingCreate = RepositoryBindingMutationRequest &
  RepositoryBindingPolicy &
  Pick<
    RepositoryBinding,
    | "companyId"
    | "provider"
    | "connectionId"
    | "repositoryIdentity"
    | "repositoryId"
    | "capabilities"
  >;

export class RepositoryBindingNotFoundError extends Error {
  override readonly name = "RepositoryBindingNotFoundError";
}

/** Stale version, duplicate repository, or reused request id. */
export class RepositoryBindingConflictError extends Error {
  override readonly name = "RepositoryBindingConflictError";
}

export type RepositoryCiItemState = {
  companyId: string;
  applicationId: string;
  repositoryBindingId: string;
  itemType: RepositoryCiItemType;
  externalKey: string;
  evidence: Evidence;
  state: string;
  sourceUpdatedAt: string;
  seenAt: string;
};

export class RepositoryCiConflictError extends Error {
  override readonly name = "RepositoryCiConflictError";
}

/**
 * Additive-correction upsert mirroring
 * recordSocialListeningMentionInTransaction: history stays in
 * evidence_records (immutable); only the current-state projection row is
 * compared/replaced, keyed by (application, binding, item type, external
 * key) and ordered by the source's own updated timestamp so an out-of-order
 * or replayed page can never regress a newer known state. For check runs,
 * external key is (head sha, workflow, check name) — not the provider's
 * check_run id — so a rerun lands as an "updated" transition of the same
 * row while the earlier run's evidence remains untouched.
 */
export async function recordRepositoryCiItemInTransaction(
  transaction: Sql,
  input: RepositoryCiItemState,
): Promise<"created" | "updated" | "unchanged" | "stale"> {
  const evidence = await recordEvidenceInTransaction(
    transaction,
    input.evidence,
  );
  const currentRows = await transaction<
    Array<{ current_evidence_id: string; source_updated_at: Date }>
  >`
    SELECT current_evidence_id, source_updated_at
      FROM repository_ci_items
     WHERE application_id = ${input.applicationId}
       AND repository_binding_id = ${input.repositoryBindingId}
       AND item_type = ${input.itemType}
       AND external_key = ${input.externalKey}
     FOR UPDATE
  `;
  const current = currentRows[0];
  if (!current) {
    // A concurrent recordItem for the same key can also reach this branch
    // (SELECT ... FOR UPDATE locks nothing when the row does not yet
    // exist). ON CONFLICT DO NOTHING avoids a unique-violation error on the
    // loser; a re-read below then compares/updates against the winner's row
    // instead of returning a false "created".
    const inserted = await transaction<Array<{ application_id: string }>>`
      INSERT INTO repository_ci_items (
        application_id, company_id, repository_binding_id, item_type,
        external_key, current_evidence_id, state, source_updated_at,
        first_seen_at, last_seen_at
      ) VALUES (
        ${input.applicationId}, ${input.companyId}, ${input.repositoryBindingId},
        ${input.itemType}, ${input.externalKey}, ${evidence.id}, ${input.state},
        ${input.sourceUpdatedAt}, ${input.seenAt}, ${input.seenAt}
      )
      ON CONFLICT (application_id, repository_binding_id, item_type, external_key)
      DO NOTHING
      RETURNING application_id
    `;
    if (inserted[0]) return "created";
    return recordRepositoryCiItemInTransaction(transaction, input);
  }
  const incomingTime = new Date(input.sourceUpdatedAt).getTime();
  const currentTime = current.source_updated_at.getTime();
  if (incomingTime < currentTime) return "stale";
  if (incomingTime === currentTime) {
    if (current.current_evidence_id !== evidence.id) {
      throw new RepositoryCiConflictError(
        "A repository CI item source version changed without a newer timestamp",
      );
    }
    await transaction`
      UPDATE repository_ci_items SET last_seen_at = GREATEST(last_seen_at, ${input.seenAt})
       WHERE application_id = ${input.applicationId}
         AND repository_binding_id = ${input.repositoryBindingId}
         AND item_type = ${input.itemType} AND external_key = ${input.externalKey}
    `;
    return "unchanged";
  }
  await transaction`
    UPDATE repository_ci_items SET current_evidence_id = ${evidence.id},
           state = ${input.state}, source_updated_at = ${input.sourceUpdatedAt},
           last_seen_at = GREATEST(last_seen_at, ${input.seenAt})
     WHERE application_id = ${input.applicationId}
       AND repository_binding_id = ${input.repositoryBindingId}
       AND item_type = ${input.itemType} AND external_key = ${input.externalKey}
  `;
  return "updated";
}

export type RepositoryCiItemRow = {
  itemType: RepositoryCiItemType;
  externalKey: string;
  state: string;
  sourceUpdatedAt: string;
  firstSeenAt: string;
  lastSeenAt: string;
  evidenceId: string;
  content: Evidence["content"];
};

type BindingRow = {
  id: string;
  company_id: string;
  application_id: string;
  provider: string;
  connection_id: string;
  repository_identity: string;
  repository_id: string;
  owner: string;
  name: string;
  allowed_base_branches: string[];
  allowed_workflows: string[];
  issue_project: string | null;
  capabilities: string[];
  enabled: boolean;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: Date;
  updated_at: Date;
};

const BINDING_COLUMNS = [
  "id",
  "company_id",
  "application_id",
  "provider",
  "connection_id",
  "repository_identity",
  "repository_id",
  "owner",
  "name",
  "allowed_base_branches",
  "allowed_workflows",
  "issue_project",
  "capabilities",
  "enabled",
  "version",
  "created_by",
  "updated_by",
  "created_at",
  "updated_at",
] as const;

function mapBinding(row: BindingRow): RepositoryBinding {
  return {
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    provider: row.provider,
    connectionId: row.connection_id,
    repositoryIdentity: row.repository_identity,
    repositoryId: row.repository_id,
    owner: row.owner,
    name: row.name,
    allowedBaseBranches: row.allowed_base_branches,
    allowedWorkflows: row.allowed_workflows,
    issueProject: row.issue_project,
    capabilities: row.capabilities,
    enabled: row.enabled,
    version: row.version,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** Reuse the binding mapper while holding the row against policy changes. */
export async function readRepositoryBindingForShareInTransaction(
  transaction: TransactionSql,
  applicationId: string,
  bindingId: string,
): Promise<RepositoryBinding | null> {
  const rows = await transaction<BindingRow[]>`
    SELECT ${transaction(BINDING_COLUMNS)}
      FROM repository_bindings
     WHERE application_id = ${applicationId} AND id = ${bindingId}
     FOR SHARE
  `;
  return rows[0] ? mapBinding(rows[0]) : null;
}

type MutationOperation = "create" | "update" | "set_enabled";

export interface RepositoryCiEvidenceStore {
  /** Idempotent by request id; a duplicate repository conflicts. */
  createBinding(
    input: RepositoryBindingCreate,
    precondition?: RepositoryBindingPrecondition,
  ): Promise<RepositoryBindingMutationResult>;
  /** Replaces the mutable policy only when the version still matches. */
  updateBindingPolicy(
    input: RepositoryBindingMutationRequest & {
      bindingId: string;
      expectedVersion: number;
      policy: RepositoryBindingPolicy;
    },
  ): Promise<RepositoryBindingMutationResult>;
  setBindingEnabled(
    input: RepositoryBindingMutationRequest & {
      bindingId: string;
      expectedVersion: number;
      enabled: boolean;
    },
    precondition?: RepositoryBindingPrecondition,
  ): Promise<RepositoryBindingMutationResult>;
  getBinding(
    applicationId: string,
    bindingId: string,
  ): Promise<RepositoryBinding | null>;
  listBindings(applicationId: string): Promise<readonly RepositoryBinding[]>;
  getCursor(
    applicationId: string,
    provider: string,
    stream: string,
  ): Promise<CollectionCursor | null>;
  recordCollectionSuccess(cursor: CollectionCursor): Promise<CollectionCursor>;
  recordCollectionFailure(cursor: CollectionCursor): Promise<CollectionCursor>;
  getItemState(
    applicationId: string,
    repositoryBindingId: string,
    itemType: RepositoryCiItemType,
    externalKey: string,
  ): Promise<{ state: string; sourceUpdatedAt: string } | null>;
  recordItem(
    input: RepositoryCiItemState,
  ): Promise<"created" | "updated" | "unchanged" | "stale">;
  listItems(
    applicationId: string,
    repositoryBindingId: string,
    options?: { itemType?: RepositoryCiItemType; limit?: number },
  ): Promise<readonly RepositoryCiItemRow[]>;
}

export class PostgresRepositoryCiEvidenceStore implements RepositoryCiEvidenceStore {
  private readonly cursors: PostgresMeasurementStore;

  constructor(private readonly sql: Sql) {
    this.cursors = new PostgresMeasurementStore(sql);
  }

  createBinding(
    input: RepositoryBindingCreate,
    precondition?: RepositoryBindingPrecondition,
  ): Promise<RepositoryBindingMutationResult> {
    return this.mutate(input, "create", precondition, async (transaction) => {
      const rows = await transaction<BindingRow[]>`
        INSERT INTO repository_bindings (
          company_id, application_id, provider, connection_id,
          repository_identity, repository_id, owner, name,
          allowed_base_branches, allowed_workflows, issue_project,
          capabilities, enabled, created_by, updated_by
        ) VALUES (
          ${input.companyId}, ${input.applicationId}, ${input.provider},
          ${input.connectionId}, ${input.repositoryIdentity},
          ${input.repositoryId}, ${input.owner}, ${input.name},
          ${transaction.json([...input.allowedBaseBranches])},
          ${transaction.json([...input.allowedWorkflows])},
          ${input.issueProject}, ${transaction.json([...input.capabilities])},
          true, ${input.actorId}, ${input.actorId}
        )
        ON CONFLICT (application_id, provider, repository_id) DO NOTHING
        RETURNING ${transaction(BINDING_COLUMNS)}
      `;
      if (!rows[0])
        throw new RepositoryBindingConflictError(
          "This repository is already bound for the application",
        );
      return rows[0];
    });
  }

  updateBindingPolicy(
    input: RepositoryBindingMutationRequest & {
      bindingId: string;
      expectedVersion: number;
      policy: RepositoryBindingPolicy;
    },
  ): Promise<RepositoryBindingMutationResult> {
    const { policy } = input;
    return this.mutate(input, "update", undefined, (transaction) =>
      this.versionedUpdate(
        transaction,
        input,
        transaction`
          owner = ${policy.owner}, name = ${policy.name},
          allowed_base_branches = ${transaction.json([...policy.allowedBaseBranches])},
          allowed_workflows = ${transaction.json([...policy.allowedWorkflows])},
          issue_project = ${policy.issueProject}
        `,
      ),
    );
  }

  setBindingEnabled(
    input: RepositoryBindingMutationRequest & {
      bindingId: string;
      expectedVersion: number;
      enabled: boolean;
    },
    precondition?: RepositoryBindingPrecondition,
  ): Promise<RepositoryBindingMutationResult> {
    return this.mutate(input, "set_enabled", precondition, (transaction) =>
      this.versionedUpdate(
        transaction,
        input,
        transaction`enabled = ${input.enabled}`,
      ),
    );
  }

  async getBinding(
    applicationId: string,
    bindingId: string,
  ): Promise<RepositoryBinding | null> {
    const rows = await this.sql<BindingRow[]>`
      SELECT ${this.sql(BINDING_COLUMNS)} FROM repository_bindings
       WHERE application_id = ${applicationId} AND id = ${bindingId}
    `;
    const row = rows[0];
    return row ? mapBinding(row) : null;
  }

  async listBindings(
    applicationId: string,
  ): Promise<readonly RepositoryBinding[]> {
    const rows = await this.sql<BindingRow[]>`
      SELECT ${this.sql(BINDING_COLUMNS)} FROM repository_bindings
       WHERE application_id = ${applicationId}
       ORDER BY created_at ASC, id ASC
    `;
    return rows.map(mapBinding);
  }

  /**
   * One transaction per request id: the advisory lock serializes concurrent
   * retries of the same request, so exactly one applies the mutation and
   * every other attempt replays its recorded snapshot. The binding row
   * itself is serialized by the version predicate in versionedUpdate.
   */
  private mutate(
    request: RepositoryBindingMutationRequest,
    operation: MutationOperation,
    precondition: RepositoryBindingPrecondition | undefined,
    apply: (transaction: Sql) => Promise<BindingRow>,
  ): Promise<RepositoryBindingMutationResult> {
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${request.applicationId}:repository-binding-request:${request.requestId}`}, 0)
        )
      `;
      const prior = await transaction<
        Array<{
          operation: MutationOperation;
          request_sha256: string;
          result: RepositoryBinding;
        }>
      >`
        SELECT operation, request_sha256, result
          FROM repository_binding_mutations
         WHERE application_id = ${request.applicationId}
           AND request_id = ${request.requestId}
      `;
      if (prior[0]) {
        if (
          prior[0].operation !== operation ||
          prior[0].request_sha256 !== request.requestSha256
        )
          throw new RepositoryBindingConflictError(
            "Request id was already used for a different binding mutation",
          );
        return { binding: prior[0].result, replayed: true };
      }
      await precondition?.(transaction);
      const binding = mapBinding(await apply(transaction));
      await transaction`
        INSERT INTO repository_binding_mutations (
          application_id, company_id, request_id, binding_id, operation,
          request_sha256, binding_version, result, actor_id
        ) VALUES (
          ${binding.applicationId}, ${binding.companyId}, ${request.requestId},
          ${binding.id}, ${operation}, ${request.requestSha256},
          ${binding.version}, ${transaction.json(binding)}, ${request.actorId}
        )
      `;
      return { binding, replayed: false };
    });
  }

  private async versionedUpdate(
    transaction: Sql,
    input: RepositoryBindingMutationRequest & {
      bindingId: string;
      expectedVersion: number;
    },
    assignments: ReturnType<Sql>,
  ): Promise<BindingRow> {
    // READ COMMITTED re-evaluates the version predicate after a concurrent
    // writer commits, so of two updates at the same version one wins.
    const rows = await transaction<BindingRow[]>`
      UPDATE repository_bindings
         SET ${assignments}, version = version + 1,
             updated_by = ${input.actorId}, updated_at = clock_timestamp()
       WHERE application_id = ${input.applicationId}
         AND id = ${input.bindingId}
         AND version = ${input.expectedVersion}
      RETURNING ${transaction(BINDING_COLUMNS)}
    `;
    if (rows[0]) return rows[0];
    const current = await transaction<Array<{ version: number }>>`
      SELECT version FROM repository_bindings
       WHERE application_id = ${input.applicationId} AND id = ${input.bindingId}
    `;
    if (!current[0])
      throw new RepositoryBindingNotFoundError(
        "Repository binding was not found for this application",
      );
    throw new RepositoryBindingConflictError(
      `Repository binding changed (expected version ${String(input.expectedVersion)}, current ${String(current[0].version)}); reload and retry`,
    );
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

  async getItemState(
    applicationId: string,
    repositoryBindingId: string,
    itemType: RepositoryCiItemType,
    externalKey: string,
  ): Promise<{ state: string; sourceUpdatedAt: string } | null> {
    const rows = await this.sql<
      Array<{ state: string; source_updated_at: Date }>
    >`
      SELECT state, source_updated_at
        FROM repository_ci_items
       WHERE application_id = ${applicationId}
         AND repository_binding_id = ${repositoryBindingId}
         AND item_type = ${itemType}
         AND external_key = ${externalKey}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      state: row.state,
      sourceUpdatedAt: row.source_updated_at.toISOString(),
    };
  }

  async recordItem(
    input: RepositoryCiItemState,
  ): Promise<"created" | "updated" | "unchanged" | "stale"> {
    return this.sql.begin((rawTransaction) =>
      recordRepositoryCiItemInTransaction(
        rawTransaction as unknown as Sql,
        input,
      ),
    );
  }

  async listItems(
    applicationId: string,
    repositoryBindingId: string,
    options: { itemType?: RepositoryCiItemType; limit?: number } = {},
  ): Promise<readonly RepositoryCiItemRow[]> {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const rows = await this.sql<
      Array<{
        item_type: RepositoryCiItemType;
        external_key: string;
        state: string;
        source_updated_at: Date;
        first_seen_at: Date;
        last_seen_at: Date;
        evidence_id: string;
        content: Evidence["content"];
      }>
    >`
      SELECT item.item_type, item.external_key, item.state,
             item.source_updated_at, item.first_seen_at, item.last_seen_at,
             item.current_evidence_id AS evidence_id, evidence.content
        FROM repository_ci_items item
        JOIN evidence_records evidence
          ON evidence.application_id = item.application_id
         AND evidence.id = item.current_evidence_id
       WHERE item.application_id = ${applicationId}
         AND item.repository_binding_id = ${repositoryBindingId}
         AND (${options.itemType ?? null}::text IS NULL OR item.item_type = ${options.itemType ?? null})
       ORDER BY item.source_updated_at DESC, item.external_key ASC
       LIMIT ${limit}
    `;
    return rows.map((row) => ({
      itemType: row.item_type,
      externalKey: row.external_key,
      state: row.state,
      sourceUpdatedAt: row.source_updated_at.toISOString(),
      firstSeenAt: row.first_seen_at.toISOString(),
      lastSeenAt: row.last_seen_at.toISOString(),
      evidenceId: row.evidence_id,
      content: row.content,
    }));
  }
}
