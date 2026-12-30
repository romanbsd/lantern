import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  OpenSoulBindingConflictError,
  PostgresOpenSoulTaskStore,
  type OpenSoulTaskCommand,
} from "../src/opensoul-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("OpenSoul store PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_opensoul_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "71717171-7171-4717-8717-717171717171";
  const otherApplicationId = "72727272-7272-4727-8727-727272727272";
  let sql: ReturnType<typeof postgres>;
  let store: PostgresOpenSoulTaskStore;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const directory = new URL("../migrations/", import.meta.url);
    const source = readdirSync(directory)
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) => readFileSync(new URL(name, directory), "utf8"))
      .join("\n");
    await sql.unsafe(source);
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'opensoul-spore', 'Spore', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'opensoul-other', 'Other', 'active', 1000000)`;
    store = new PostgresOpenSoulTaskStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("persists scoped bindings and a restart-recoverable pending task", async () => {
    const input = command();
    const first = await store.prepareTask(input, "a".repeat(64));
    const repeated = await store.prepareTask(input, "a".repeat(64));

    expect(first.runId).toBeNull();
    expect(repeated.openSoulTaskId).toBe(input.openSoulTaskId);
    expect(await store.listPending()).toEqual([
      expect.objectContaining({ openSoulTaskId: input.openSoulTaskId }),
    ]);
    const bindings = await sql<
      Array<{
        opensoul_company_id: string;
        opensoul_application_id: string;
        lantern_role: string;
      }>
    >`
      SELECT c.opensoul_company_id, a.opensoul_application_id, g.lantern_role
        FROM opensoul_company_bindings c
        JOIN applications a ON a.company_id = c.company_id
        JOIN opensoul_agent_bindings g ON g.application_id = a.id
       WHERE a.id = ${applicationId}
    `;
    expect(bindings[0]).toEqual({
      opensoul_company_id: input.openSoulCompanyId,
      opensoul_application_id: input.openSoulProjectId,
      lantern_role: input.role,
    });
  });

  it("rejects task, project, and role rebinding", async () => {
    await expect(
      store.prepareTask(
        { ...command(), input: { changed: true } },
        "b".repeat(64),
      ),
    ).rejects.toBeInstanceOf(OpenSoulBindingConflictError);
    await expect(
      store.prepareTask(
        {
          ...command(),
          openSoulTaskId: "different-task",
          openSoulProjectId: "different-project",
        },
        "c".repeat(64),
      ),
    ).rejects.toBeInstanceOf(OpenSoulBindingConflictError);
    await expect(
      store.prepareTask(
        {
          ...command(),
          openSoulTaskId: "different-task",
          role: "creative",
        },
        "d".repeat(64),
      ),
    ).rejects.toBeInstanceOf(OpenSoulBindingConflictError);
  });

  it("claims nonces once and projects run progress, accounting, and evidence", async () => {
    const nonce = "81818181-8181-4818-8818-818181818181";
    await expect(
      store.claimNonce(
        "opensoul",
        nonce,
        "e".repeat(64),
        new Date(Date.now() + 60_000),
      ),
    ).resolves.toBe(true);
    await expect(
      store.claimNonce(
        "opensoul",
        nonce,
        "e".repeat(64),
        new Date(Date.now() + 60_000),
      ),
    ).resolves.toBe(false);

    const runId = "82828282-8282-4828-8828-828282828282";
    await sql`
      INSERT INTO agent_runs (
        id, company_id, application_id, role, capability, status, input,
        idempotency_key, trace_id, requested_by_kind, requested_by_id,
        completed_at
      ) VALUES (
        ${runId}, ${companyId}, ${applicationId}, 'strategist',
        'marketing.strategy', 'completed', ${sql.json({ objective: "Improve onboarding" })},
        ${command().idempotencyKey}, ${"83838383-8383-4838-8838-838383838383"},
        'service', ${`opensoul:${command().openSoulAgentId}`}, now()
      )
    `;
    await store.attachRun(companyId, command().openSoulTaskId, runId);
    await sql`
      INSERT INTO agent_messages (
        id, company_id, application_id, run_id, sender, recipient, kind,
        capability, payload, schema_ref, schema_hash, idempotency_key,
        sequence, trace_id, created_by_kind, created_by_id
      ) VALUES (
        ${"89898989-8989-4898-8898-898989898989"}, ${companyId},
        ${applicationId}, ${runId}, 'service:opensoul', ${command().recipient},
        'command', 'marketing.strategy', ${sql.json(command().input as Parameters<typeof sql.json>[0])}, 'schema',
        ${"f".repeat(64)}, ${command().idempotencyKey}, 0,
        ${"85858585-8585-4858-8858-858585858585"}, 'service',
        ${`opensoul:${command().openSoulAgentId}`}
      ), (
        ${"84848484-8484-4848-8848-848484848484"}, ${companyId},
        ${applicationId}, ${runId}, 'worker', 'opensoul', 'progress',
        'marketing.strategy', ${sql.json({ stage: "research" })}, 'schema',
        ${"f".repeat(64)}, 'progress-1', 1,
        ${"85858585-8585-4858-8858-858585858585"}, 'service', 'worker'
      )
    `;
    await sql`
      INSERT INTO budget_reservations (
        application_id, idempotency_key, request_sha256, agent_run_id,
        agent_id, tool_id, billing_month, estimated_cost_micros,
        actual_cost_micros, status
      ) VALUES (
        ${applicationId}, 'opensoul-cost', ${"1".repeat(64)}, ${runId},
        'strategist', 'openai', '2026-09', 250, 200, 'settled'
      )
    `;
    await sql`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, provenance, trace_id,
        causation_id, created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${"86868686-8686-4868-8868-868686868686"},
        ${companyId}, 'pagespeed', now(), ${sql.json({ score: 0.9 })},
        ${"2".repeat(64)}, 0.9, 'internal', ${sql.json([])},
        ${"87878787-8787-4878-8878-878787878787"}, ${runId},
        'service', 'collector'
      )
    `;

    await expect(store.findRunId(command())).resolves.toBe(runId);
    await expect(store.listProgress(runId)).resolves.toEqual([
      expect.objectContaining({ sequence: 1, payload: { stage: "research" } }),
    ]);
    await expect(store.getAccounting(applicationId, runId)).resolves.toEqual({
      estimatedCostMicros: "250",
      actualCostMicros: "200",
    });
    await expect(store.listEvidence(applicationId, runId)).resolves.toEqual([
      expect.objectContaining({
        source: "pagespeed",
        contentSha256: "2".repeat(64),
      }),
    ]);
    await expect(store.listPending()).resolves.toEqual([]);
  });
}

function command(): OpenSoulTaskCommand {
  return {
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId: "71717171-7171-4717-8717-717171717171",
    openSoulCompanyId: "opensoul-company",
    openSoulProjectId: "opensoul-project-spore",
    openSoulAgentId: "opensoul-agent-strategist",
    openSoulTaskId: "opensoul-task-1",
    role: "strategist",
    capability: "marketing.strategy",
    input: { objective: "Improve onboarding" },
    recipient: "marketing-strategist",
    idempotencyKey: "opensoul:task:opensoul-task-1",
    deadline: null,
  };
}
