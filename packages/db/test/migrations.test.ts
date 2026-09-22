import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DatabaseClient } from "../src/client.js";
import { applyMigrations } from "../src/migrations.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

function migrationSql() {
  const hashes = new Map<string, string>();
  const executedSources: string[] = [];
  const main = (async () => []) as unknown as DatabaseClient["sql"];
  main.begin = async (callback) => {
    const transaction = (async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      const statement = strings.join("?").toLowerCase();
      if (statement.includes("select sha256")) {
        const hash = hashes.get(String(values[0]));
        return hash ? [{ sha256: hash }] : [];
      }
      if (statement.includes("insert into lantern_schema_migrations")) {
        hashes.set(String(values[0]), String(values[1]));
      }
      return [];
    }) as typeof main;
    transaction.unsafe = async (source: string) => {
      executedSources.push(source);
      return [] as never;
    };
    // postgres.js exposes a highly generic callback result at this fake boundary.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return callback(transaction);
  };
  return { sql: main, hashes, executedSources };
}

describe("applyMigrations", () => {
  it("defines campaign-scoped release artifacts and evidence-backed verification", async () => {
    const source = await readFile(
      new URL("../migrations/0035_release_artifacts.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE release_artifacts");
    expect(source).toContain("release_artifacts_campaign_fk");
    expect(source).toContain("release_artifacts_artifact_evidence_fk");
    expect(source).toContain("release_artifacts_verification_shape");
    expect(source).toContain("CREATE TABLE release_artifact_mutations");
  });
  it("defines project-scoped campaigns and exact deliverable provenance", async () => {
    const source = await readFile(
      new URL("../migrations/0024_campaign_planning.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE campaigns");
    expect(source).toContain("CREATE TABLE campaign_deliverables");
    expect(source).toContain("CREATE TABLE campaign_mutations");
    expect(source).toContain(
      "FOREIGN KEY (application_id, asset_revision_id, asset_id)",
    );
    expect(source).toContain("REFERENCES agent_runs(application_id, id)");
    expect(source).toContain("REFERENCES external_actions(application_id, id)");
    expect(source).toContain("PRIMARY KEY (application_id, request_id)");
  });

  it("separates public structural templates from application-private defaults", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0025_campaign_templates_calendar.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE public_campaign_templates");
    expect(source).toContain("CREATE TABLE application_campaign_templates");
    expect(source).toContain("CREATE TABLE campaign_template_instantiations");
    expect(source).toContain("campaign_template_instantiations_application_fk");
    expect(source).toContain("'calendar', 'instantiate'");
  });

  it("keeps Payload draft projections scoped and tied to immutable evidence", async () => {
    const source = await readFile(
      new URL("../migrations/0026_payload_content_drafts.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE payload_content_drafts");
    expect(source).toContain("FOREIGN KEY (application_id, asset_id)");
    expect(source).toContain(
      "FOREIGN KEY (application_id, preview_evidence_id)",
    );
    expect(source).toContain("UNIQUE (application_id, asset_id, locale)");
    expect(source).toContain("UNIQUE (application_id, provider_document_id)");
  });

  it("records project-scoped Payload publication and compensation evidence", async () => {
    const source = await readFile(
      new URL("../migrations/0027_payload_publications.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE payload_publication_events");
    expect(source).toContain("UNIQUE (application_id, action_id)");
    expect(source).toContain("FOREIGN KEY (application_id, evidence_id)");
    expect(source).toContain(
      "FOREIGN KEY (application_id, compensates_action_id)",
    );
    expect(source).toContain("next_attempt_at >= created_at");
    expect(source).toContain("payload_publication_one_open_per_document");
  });

  it("defines revision-bound localized variants and attributable outcomes", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0029_localized_creative_variants.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE localized_creative_variants");
    expect(source).toContain(
      "CREATE TABLE localized_creative_variant_revisions",
    );
    expect(source).toContain(
      "CREATE TABLE localized_creative_variant_outcomes",
    );
    expect(source).toContain("FOREIGN KEY (application_id, evidence_id)");
    expect(source).toContain("assets_stale_localized_creative_variants");
    expect(source).toContain("ADD COLUMN variant_id uuid");
  });

  it("defines immutable scoped store snapshots and revision-bound proposals", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0031_store_listing_workspace.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE store_listing_snapshots");
    expect(source).toContain("CREATE TABLE store_listing_snapshot_evidence");
    expect(source).toContain("CREATE TABLE store_listing_proposals");
    expect(source).toContain("FOREIGN KEY (application_id, base_snapshot_id)");
    expect(source).toContain("REFERENCES opportunities(application_id, id)");
    expect(source).toContain("store_listing_snapshots_immutable");
    expect(source).toContain("store_listing_proposals_immutable");
  });

  it("defines first-party feedback with shared evidence privacy and scoped triage", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0032_product_feedback_intake.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("ALTER COLUMN connection_id DROP NOT NULL");
    expect(source).toContain("customer_voice_items_connection_origin");
    expect(source).toContain("CREATE TABLE product_feedback_submissions");
    expect(source).toContain("CREATE TABLE product_feedback_events");
    expect(source).toContain("product_feedback_voice_fk");
    expect(source).toContain("UNIQUE (application_id, request_id)");
  });

  it("defines immutable, policy-versioned, project-scoped asset reviews", async () => {
    const source = await readFile(
      new URL("../migrations/0022_content_review.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("ADD COLUMN author_id");
    expect(source).toContain("CREATE TABLE content_review_policies");
    expect(source).toContain("CREATE TABLE asset_revisions");
    expect(source).toContain("CREATE TABLE asset_reviews");
    expect(source).toContain("UNIQUE (application_id, request_id)");
    expect(source).toContain(
      "FOREIGN KEY (application_id, previous_review_id)",
    );
    expect(source).not.toMatch(/UPDATE asset_reviews/);
  });

  it("defines scoped Eve run correlation and recovery state", async () => {
    const source = await readFile(
      new URL("../migrations/0020_eve_run_bindings.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE eve_run_bindings");
    expect(source).toContain("PRIMARY KEY (application_id, run_id)");
    expect(source).toContain("eve_run_bindings_run_fk");
    expect(source).toContain("REFERENCES agent_runs(application_id, id)");
    expect(source).toContain("eve_run_bindings_session_unique");
    expect(source).toContain("status IN ('creating', 'active', 'waiting'");
  });

  it("defines platform-scoped Eve fleet desired state seeded with marketing roles", async () => {
    const source = await readFile(
      new URL("../migrations/0028_eve_fleet_agents.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE eve_fleet_agents");
    expect(source).toContain(
      "CONSTRAINT eve_fleet_agents_port_unique UNIQUE (port)",
    );
    expect(source).toContain("'director'");
    expect(source).toContain("20200");
    expect(source).toContain("'lifecycle-manager'");
    expect(source).toContain("20207");
    expect(source).not.toMatch(/\bapplication_id\b/);
  });

  it("defines versioned opportunity ranking and append-only dispositions", async () => {
    const source = await readFile(
      new URL("../migrations/0019_opportunity_planning.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE opportunity_ranking_policies");
    expect(source).toContain("CREATE TABLE opportunity_ranking_evaluations");
    expect(source).toContain("CREATE TABLE opportunity_dispositions");
    expect(source).toContain("FOREIGN KEY (application_id, opportunity_id)");
    expect(source).toContain("UNIQUE (application_id, request_id)");
    expect(source).not.toMatch(/UPDATE opportunities/);
  });

  it("defines immutable measurement facts, content-addressed artifacts, and versioned cursors", async () => {
    const source = await readFile(
      new URL("../migrations/0015_unified_measurement.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE raw_artifacts");
    expect(source).toContain("CREATE TABLE metric_series");
    expect(source).toContain("CREATE TABLE metric_observations");
    expect(source).toContain("CREATE TABLE collection_cursors");
    expect(source).toContain("metric_observations_normalization_unique");
    expect(source).toContain("collection_cursors_stream_unique");
    expect(source).toContain("evidence_records_raw_artifact_fk");
    expect(source).toContain("ON DELETE RESTRICT NOT VALID");
    expect(source).not.toMatch(/UPDATE metric_observations/);
  });
  it("defines durable OpenSoul bindings, task recovery, and replay protection", async () => {
    const source = await readFile(
      new URL("../migrations/0014_opensoul_bridge.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE opensoul_company_bindings");
    expect(source).toContain("CREATE TABLE opensoul_agent_bindings");
    expect(source).toContain("CREATE TABLE opensoul_tasks");
    expect(source).toContain("opensoul_tasks_run_fk");
    expect(source).toContain("WHERE run_id IS NULL");
    expect(source).toContain("CREATE TABLE opensoul_request_nonces");
    expect(source).toContain("PRIMARY KEY (service_id, nonce)");
  });
  it("defines explicitly scoped integration connections without credential values", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0013_integration_connections.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE integration_connections");
    expect(source).toContain("scope = 'portfolio' AND application_id IS NULL");
    expect(source).toContain("NULLS NOT DISTINCT");
    expect(source).toContain("secret_ref text");
    expect(source).not.toContain("secret_value");
  });
  it("defines searchable and deduplicated operational alert state", async () => {
    const source = await readFile(
      new URL("../migrations/0012_operational_alerts.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE operational_alerts");
    expect(source).toContain("fingerprint text NOT NULL UNIQUE");
    expect(source).toContain("occurrence_count integer NOT NULL DEFAULT 1");
    expect(source).toContain("operational_alerts_open_idx");
    expect(source).toContain("USING gin (search_document)");
  });

  it("adds bounded authoritative evidence content with a legacy backfill", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0011_authoritative_evidence_content.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("ADD COLUMN content jsonb");
    expect(source).toContain("legacyContentSha256");
    expect(source).toContain("ALTER COLUMN content SET NOT NULL");
    expect(source).toContain("USING gin (content jsonb_path_ops)");
  });

  it("defines run-scoped, provenance-bearing lifecycle materialization", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0010_agent_lifecycle_materialization.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE agent_lifecycle_materializations");
    expect(source).toContain("result_sha256");
    expect(source).toContain("response_id");
    expect(source).toContain("agent_lifecycle_materializations_run_fk");
    expect(source).toContain("REFERENCES agent_runs(application_id, id)");
  });

  it("defines the application-scoped evidence-to-learning causal chain", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0009_evidence_learning_lifecycle.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE observations");
    expect(source).toContain("CREATE TABLE opportunity_observations");
    expect(source).toContain("CREATE TABLE hypothesis_opportunities");
    expect(source).toContain("CREATE TABLE experiment_outcome_evidence");
    expect(source).toContain("experiments_hypothesis_fk");
    expect(source).toContain("experiment_events_application_request_unique");
  });
  it("defines lease-safe governed execution and projection queues", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0008_governed_execution_and_projection.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("execution_lease_id");
    expect(source).toContain("company_events_pending_idx");
    expect(source).toContain("memory_outbox_pending_idx");
    expect(source).toContain("dead_lettered_at");
  });
  it("defines searchable, scoped, and retention-friendly audit storage", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0006_production_observability.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE audit_events");
    expect(source).toContain("level text NOT NULL DEFAULT 'info'");
    expect(source).toContain("search_document tsvector GENERATED ALWAYS AS");
    expect(source).toContain("USING gin (search_document)");
    expect(source).toContain("audit_events_application_idx");
    expect(source).toContain("audit_events_run_idx");
    expect(source).toContain("ON DELETE SET NULL");
  });

  it("defines scoped exactly-once experiment decision materializations", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0047_experiment_decision_materializations.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain(
      "CREATE TABLE experiment_decision_materializations",
    );
    expect(source).toContain("FOREIGN KEY (application_id, decision_id)");
    expect(source).toContain("UNIQUE (application_id, decision_id)");
    expect(source).toContain("UNIQUE (application_id, lifecycle_request_id)");
    expect(source).toContain("effect_kind = 'no_change'");
    expect(source).toContain("request_id = decision_id");
  });

  it("defines an evidence-cited product roadmap decision ledger", async () => {
    const source = await readFile(
      new URL(
        "../migrations/0048_product_roadmap_decision_ledger.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE product_roadmap_items");
    expect(source).toContain("CREATE TABLE product_roadmap_decisions");
    expect(source).toContain(
      "product_roadmap_decisions_document_identity_check",
    );
    expect(source).toContain("product_roadmap_decisions_no_self_supersession");
    expect(source).toContain(
      "CONSTRAINT product_roadmap_items_request_unique\n    UNIQUE (application_id, request_id)",
    );
    expect(source).toContain(
      "CONSTRAINT product_roadmap_decisions_request_unique",
    );
    expect(source).toContain(
      "FOREIGN KEY (application_id, supersedes_decision_id)\n    REFERENCES product_roadmap_decisions(application_id, id)",
    );
    expect(source).toContain("sequence bigint GENERATED ALWAYS AS IDENTITY");
  });

  it("defines an application-scoped social listening mention projection", async () => {
    const source = await readFile(
      new URL("../migrations/0050_social_listening.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE social_listening_mentions");
    expect(source).toContain(
      "PRIMARY KEY (application_id, provider, external_key_sha256)",
    );
    expect(source).toContain("social_listening_mentions_application_fk");
    expect(source).toContain("social_listening_mentions_connection_fk");
    expect(source).toContain("social_listening_mentions_evidence_fk");
    expect(source).toContain(
      "lifecycle text NOT NULL CHECK (lifecycle IN ('active', 'deleted'))",
    );
  });

  it("defines application-scoped repository bindings and CI projections", async () => {
    const source = await readFile(
      new URL("../migrations/0051_repository_ci_evidence.sql", import.meta.url),
      "utf8",
    );
    expect(source).toContain("CREATE TABLE repository_bindings");
    expect(source).toContain("CREATE TABLE repository_ci_items");
    expect(source).toContain("repository_bindings_application_fk");
    expect(source).toContain("repository_bindings_connection_fk");
    expect(source).toContain("repository_ci_items_evidence_fk");
    expect(source).toContain(
      "PRIMARY KEY (application_id, repository_binding_id, item_type, external_key)",
    );
  });

  it("applies only named SQL migrations in deterministic order once", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lantern-migrations-"));
    temporaryDirectories.push(directory);
    await Promise.all([
      writeFile(join(directory, "002_second.sql"), "SELECT 2;"),
      writeFile(join(directory, "001_first.sql"), "SELECT 1;"),
      writeFile(join(directory, "notes.txt"), "ignored"),
      writeFile(join(directory, "bad name.sql"), "ignored"),
    ]);
    const state = migrationSql();

    await expect(applyMigrations(state.sql, directory)).resolves.toEqual([
      "001_first.sql",
      "002_second.sql",
    ]);
    expect(state.executedSources).toEqual(["SELECT 1;", "SELECT 2;"]);
    await expect(applyMigrations(state.sql, directory)).resolves.toEqual([]);
    expect(state.executedSources).toHaveLength(2);
  });

  it("fails closed when an already-applied migration is modified", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lantern-migrations-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "001_foundation.sql");
    await writeFile(path, "SELECT 1;");
    const state = migrationSql();
    await applyMigrations(state.sql, directory);

    await writeFile(path, "SELECT 2;");
    await expect(applyMigrations(state.sql, directory)).rejects.toThrow(
      "Applied migration was modified: 001_foundation.sql",
    );
  });
});
