import type { CollectionCursor, Evidence } from "@lantern/company-model";
import type { Sql } from "postgres";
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
  repositoryId: string;
  owner: string;
  name: string;
  allowedBaseBranches: readonly string[];
  allowedWorkflows: readonly string[];
  issueProject: string | null;
  capabilities: readonly string[];
  enabled: boolean;
};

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
  repository_id: string;
  owner: string;
  name: string;
  allowed_base_branches: string[];
  allowed_workflows: string[];
  issue_project: string | null;
  capabilities: string[];
  enabled: boolean;
};

function mapBinding(row: BindingRow): RepositoryBinding {
  return {
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    provider: row.provider,
    connectionId: row.connection_id,
    repositoryId: row.repository_id,
    owner: row.owner,
    name: row.name,
    allowedBaseBranches: row.allowed_base_branches,
    allowedWorkflows: row.allowed_workflows,
    issueProject: row.issue_project,
    capabilities: row.capabilities,
    enabled: row.enabled,
  };
}

export interface RepositoryCiEvidenceStore {
  createBinding(
    input: Omit<RepositoryBinding, "id"> & { id?: string },
  ): Promise<RepositoryBinding>;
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

  async createBinding(
    input: Omit<RepositoryBinding, "id"> & { id?: string },
  ): Promise<RepositoryBinding> {
    const rows = await this.sql<BindingRow[]>`
      INSERT INTO repository_bindings (
        ${input.id ? this.sql`id,` : this.sql``}
        company_id, application_id, provider, connection_id, repository_id,
        owner, name, allowed_base_branches, allowed_workflows, issue_project,
        capabilities, enabled
      ) VALUES (
        ${input.id ? this.sql`${input.id},` : this.sql``}
        ${input.companyId}, ${input.applicationId}, ${input.provider},
        ${input.connectionId}, ${input.repositoryId}, ${input.owner},
        ${input.name}, ${this.sql.json(input.allowedBaseBranches)},
        ${this.sql.json(input.allowedWorkflows)}, ${input.issueProject},
        ${this.sql.json(input.capabilities)}, ${input.enabled}
      )
      RETURNING id, company_id, application_id, provider, connection_id,
                repository_id, owner, name, allowed_base_branches,
                allowed_workflows, issue_project, capabilities, enabled
    `;
    const row = rows[0];
    if (!row) throw new Error("Repository binding insert returned no row");
    return mapBinding(row);
  }

  async getBinding(
    applicationId: string,
    bindingId: string,
  ): Promise<RepositoryBinding | null> {
    const rows = await this.sql<BindingRow[]>`
      SELECT id, company_id, application_id, provider, connection_id,
             repository_id, owner, name, allowed_base_branches,
             allowed_workflows, issue_project, capabilities, enabled
        FROM repository_bindings
       WHERE application_id = ${applicationId} AND id = ${bindingId}
    `;
    const row = rows[0];
    return row ? mapBinding(row) : null;
  }

  async listBindings(
    applicationId: string,
  ): Promise<readonly RepositoryBinding[]> {
    const rows = await this.sql<BindingRow[]>`
      SELECT id, company_id, application_id, provider, connection_id,
             repository_id, owner, name, allowed_base_branches,
             allowed_workflows, issue_project, capabilities, enabled
        FROM repository_bindings
       WHERE application_id = ${applicationId}
       ORDER BY created_at ASC
    `;
    return rows.map(mapBinding);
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
