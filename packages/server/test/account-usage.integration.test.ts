import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Run } from "@lantern/company-model";
import { AccountUsageResponseSchema } from "@lantern/contracts";
import {
  EveAgentRegistry,
  EveHost,
  createPostgresEveBudgetPort,
  type EveClientPort,
  type EveStreamEvent,
} from "@lantern/agent-runtime";
import {
  createDatabaseClient,
  PostgresEveRunBindingStore,
  PostgresWorkspaceSpendingStore,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { captureAuthEmail } from "../../../test-support/auth-email.js";
import { createAuth } from "../src/auth.js";
import { createApp } from "../src/app.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("account usage PostgreSQL production boundary", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_account_usage_${randomBytes(5).toString("hex")}`;
  const origin = "https://usage.test";
  const emails = captureAuthEmail();
  let setup: ReturnType<typeof postgres>;
  let database: ReturnType<typeof createDatabaseClient>;
  let app: ReturnType<typeof createApp>;
  let fixtureReady = false;
  let customerCount = 0;

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA "${schema}"`);
    await setup.unsafe(`SET search_path TO "${schema}", public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      const migrations = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await setup.unsafe(migrations);
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651989)");
    }
    const url = new URL(databaseUrl);
    url.searchParams.set("options", `-c search_path=${schema},public`);
    database = createDatabaseClient(url.toString());
    const logger = createLogger({
      service: "account-usage-test",
      level: "silent",
    });
    const auth = createAuth(database.db, {
      secret: "integration-test-secret-with-at-least-32-characters",
      baseUrl: origin,
      trustedOrigins: [origin],
      signupEnabled: true,
      email: emails.sender,
      logger,
    });
    app = createApp({ database, auth, trustedOrigins: [origin], logger });
    fixtureReady = true;
  });

  afterAll(async () => {
    if (!fixtureReady) return;
    await database.close();
    await setup.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await setup.end({ timeout: 5 });
  });

  async function customer() {
    const email = `${randomUUID()}@example.test`;
    const signup = await request(app)
      .post("/api/auth/sign-up/email")
      .set("origin", origin)
      .set("x-forwarded-for", `192.0.2.${String(++customerCount)}`)
      .send({
        name: "Usage fixture",
        email,
        password: "correct-horse-battery-staple",
      });
    expect(signup.status).toBe(200);
    const verification = new URL(emails.take("verification", email).url);
    expect(verification.origin).toBe(origin);
    const verified = await request(app)
      .get(verification.pathname + verification.search)
      .set("origin", origin);
    expect(verified.status).toBe(302);
    const signedIn = await request(app)
      .post("/api/auth/sign-in/email")
      .set("origin", origin)
      .set("x-forwarded-for", `192.0.2.${String(customerCount)}`)
      .send({ email, password: "correct-horse-battery-staple" });
    expect(signedIn.status).toBe(200);
    const header = signedIn.headers["set-cookie"];
    if (!header) throw new Error("Sign-in returned no session cookie");
    const cookies: string[] = Array.isArray(header) ? header : [header];
    const cookie = cookies.map((value) => value.split(";", 1)[0]).join("; ");
    const workspace = await request(app)
      .post("/api/account/workspace")
      .set("origin", origin)
      .set("cookie", cookie)
      .send({});
    expect(workspace.status).toBe(201);
    const application = await request(app)
      .post("/api/account/applications")
      .set("origin", origin)
      .set("cookie", cookie)
      .send({
        requestId: randomUUID(),
        name: "Usage fixture",
        productSummary: "Isolated usage accounting",
      });
    expect(application.status).toBe(201);
    return {
      cookie,
      companyId: workspace.body.workspace.companyId as string,
      applicationId: application.body.application.id as string,
    };
  }

  async function runFor(owner: Awaited<ReturnType<typeof customer>>) {
    const id = randomUUID();
    await new PostgresWorkspaceSpendingStore(database.sql).setControl({
      companyId: owner.companyId,
      monthlyLimitMicros: "1000000",
      active: true,
      reason: "usage_fixture_funding",
      actor: { kind: "service", id: "test-operator" },
    });
    // Test-only staff activation; no customer endpoint can change these limits.
    await database.sql`UPDATE applications SET status = 'active', default_monthly_budget_micros = 1000000
      WHERE id = ${owner.applicationId}`;
    await database.sql`UPDATE budget_limits SET monthly_limit_micros = 1000000
      WHERE application_id = ${owner.applicationId}`;
    await database.sql`INSERT INTO agent_runs (id, company_id, application_id, role, capability,
      status, input, idempotency_key, trace_id, requested_by_kind, requested_by_id)
      VALUES (${id}, ${owner.companyId}, ${owner.applicationId}, 'fixture', 'marketing.fixture',
        'running', '{}', ${id}, ${id}, 'human', 'fixture-operator')`;
    return {
      id,
      companyId: owner.companyId,
      applicationId: owner.applicationId,
      capability: "marketing.fixture",
      input: {},
      traceId: id,
      createdBy: { kind: "human", id: "fixture-operator" },
    } as Run;
  }

  function runtime(events: EveStreamEvent[]) {
    const sessionId = randomUUID();
    const stream = () => ({
      sessionId,
      events: (async function* () {
        for (const event of events) yield event;
      })(),
    });
    const client: EveClientPort = {
      start: async () => stream(),
      resume: async () => {
        throw new Error("unexpected paid resume");
      },
      continue: () => {
        throw new Error("unexpected replay");
      },
      cancel: async () => {},
    };
    return new EveHost(
      client,
      new PostgresEveRunBindingStore(database.sql),
      new EveAgentRegistry([
        {
          capability: "marketing.fixture",
          agentId: "usage-fixture",
          agentRevision: "v1",
          model: "gpt-5-mini",
          modelClass: "default",
          estimatedCostMicros: 10000,
          inputMicrosPerMillionTokens: 2000,
          outputMicrosPerMillionTokens: 4000,
          toolGrants: [],
          connectionGrants: [],
        },
      ]),
      createPostgresEveBudgetPort(database.sql),
    );
  }

  it("meters real checkpoints and ledger, then reads only the logged-in owner's usage", async () => {
    const first = await customer();
    const second = await customer();
    const before = await request(app)
      .get("/api/account/usage")
      .set("cookie", first.cookie);
    expect(before.status).toBe(200);
    expect(before.body.workspace).toMatchObject({
      tokenCoverage: "no_data",
      tokens: { inputTokens: null },
    });
    const run = await runFor(first);
    const host = runtime([
      { type: "turn.started", data: { turnId: "turn-1" } },
      { type: "step.started", data: { stepIndex: 0, modelId: "gpt-5-mini" } },
      {
        type: "step.completed",
        data: {
          stepIndex: 0,
          usage: {
            inputTokens: 1000,
            outputTokens: 500,
            cacheReadTokens: 20,
            cacheWriteTokens: 0,
          },
        },
      },
      { type: "result.completed", data: { result: { answer: "fixture" } } },
      {
        type: "session.waiting",
        data: {
          usage: {
            inputTokens: 1000,
            outputTokens: 500,
            cacheReadTokens: 20,
            cacheWriteTokens: 0,
          },
        },
      },
    ]);
    const result = await host.invoke({
      run,
      message: "fixture",
      isCancellationRequested: async () => false,
    });
    expect(result.usage).toMatchObject({
      inputTokens: 1000,
      outputTokens: 500,
      costMicros: 4,
      accounting: { costSource: "configured_rate_estimate" },
    });
    const facts =
      await database.sql`SELECT fact FROM eve_model_usage_observations WHERE run_id = ${run.id}`;
    expect(facts).toHaveLength(2);
    const ledger =
      await database.sql`SELECT actual_cost_micros::text AS actual, status
      FROM budget_reservations WHERE agent_run_id = ${run.id}`;
    expect(ledger).toMatchObject([{ actual: "4", status: "settled" }]);
    const usage = await request(app)
      .get("/api/account/usage")
      .set("cookie", first.cookie);
    expect(usage.status).toBe(200);
    expect(usage.body.workspace).toMatchObject({
      eveRunCount: "1",
      tokenCoverage: "complete",
      tokens: { inputTokens: "1000", outputTokens: "500" },
      costs: { settledMicros: "4", heldEstimateMicros: "0" },
    });
    expect(
      AccountUsageResponseSchema.parse(usage.body).applications.map(
        (value: { applicationId: string }) => value.applicationId,
      ),
    ).toEqual([first.applicationId]);
    const other = await request(app)
      .get("/api/account/usage")
      .set("cookie", second.cookie)
      .set("x-company-id", first.companyId);
    expect(other.status).toBe(200);
    expect(other.body.workspace).toMatchObject({
      eveRunCount: "0",
      tokenCoverage: "no_data",
      tokens: { inputTokens: null },
      costs: { settledMicros: "0" },
    });
    expect(
      (
        await request(app)
          .get(`/api/account/usage?applicationId=${first.applicationId}`)
          .set("cookie", second.cookie)
      ).status,
    ).toBe(404);
    expect((await request(app).get("/api/account/usage")).status).toBe(401);
  });

  it("settles incomplete observed cost as an explicit pre-call estimate", async () => {
    const owner = await customer();
    const run = await runFor(owner);
    const result = await runtime([
      {
        type: "step.completed",
        data: { usage: { inputTokens: 10, outputTokens: 4, costUsd: 0.00125 } },
      },
      { type: "result.completed", data: { result: { answer: "retained" } } },
      { type: "session.waiting" },
    ]).invoke({
      run,
      message: "fixture",
      isCancellationRequested: async () => false,
    });
    expect(result.output).toEqual({ answer: "retained" });
    expect(result.usage).toMatchObject({
      costMicros: 10_000,
      accounting: {
        costSource: "precall_estimate",
        costComplete: true,
        tokenCoverage: "partial",
      },
    });
    const ledger =
      await database.sql`SELECT actual_cost_micros::text AS cost, status
      FROM budget_reservations WHERE agent_run_id = ${run.id}`;
    expect(ledger).toMatchObject([{ cost: "10000", status: "settled" }]);
    const response = await request(app)
      .get("/api/account/usage")
      .set("cookie", owner.cookie);
    expect(response.status).toBe(200);
    expect(response.body.workspace.costs).toMatchObject({
      settledMicros: "10000",
      settledByProvenance: {
        precallEstimateMicros: "10000",
        eveReportedMicros: "0",
      },
    });
  });

  it("labels legacy counters unknown, separates held amounts, and caps only the app projection", async () => {
    const owner = await customer();
    const run = await runFor(owner);
    const bindings = new PostgresEveRunBindingStore(database.sql);
    await bindings.reserve({
      applicationId: run.applicationId,
      runId: run.id,
      agentId: "legacy",
      agentRevision: "v1",
      requestSha256: "a".repeat(64),
      modelClass: "default",
      toolGrants: [],
      connectionGrants: [],
    });
    // Reproduce pre-migration usage: numeric zeros without provenance are not
    // evidence of measured zero. Do not infer their meaning from the numbers.
    await database.sql`UPDATE eve_run_bindings SET usage_accounting = NULL WHERE run_id = ${run.id}`;
    await createPostgresEveBudgetPort(database.sql).reserve({
      applicationId: run.applicationId,
      agentRunId: run.id,
      model: "gpt-5-mini",
      estimatedCostMicros: "70",
      idempotencyKey: `held:${run.id}`,
    });
    await database.sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      SELECT gen_random_uuid(), ${owner.companyId}, ${`usage-${randomUUID()}-`} || i, 'Page fixture ' || i, 'draft', 0
      FROM generate_series(1, 101) AS i`;
    const response = await request(app)
      .get("/api/account/usage")
      .set("cookie", owner.cookie);
    expect(response.status).toBe(200);
    expect(response.body.hasMore).toBe(true);
    expect(response.body.applications).toHaveLength(100);
    expect(response.body.workspace).toMatchObject({
      eveRunCount: "1",
      observedRunCount: "0",
      unknownRunCount: "1",
      tokenCoverage: "unknown",
      tokens: { inputTokens: null },
      costs: {
        settledMicros: "0",
        heldEstimateMicros: "70",
        heldReservationCount: "1",
      },
    });
    const filtered = await request(app)
      .get(`/api/account/usage?applicationId=${owner.applicationId}`)
      .set("cookie", owner.cookie);
    expect(filtered.status).toBe(200);
    expect(filtered.body.applications).toHaveLength(1);
    expect(filtered.body.hasMore).toBe(false);
    expect(filtered.body.workspace.costs.heldEstimateMicros).toBe("70");
  });
}
