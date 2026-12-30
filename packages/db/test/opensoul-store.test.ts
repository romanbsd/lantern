import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import {
  OpenSoulApplicationNotActiveError,
  OpenSoulBindingConflictError,
  PostgresOpenSoulTaskStore,
  type OpenSoulTaskCommand,
} from "../src/opensoul-store.js";

const now = new Date("2026-09-03T08:00:00.000Z");

function command(): OpenSoulTaskCommand {
  return {
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId: "a1111111-1111-4111-8111-111111111111",
    openSoulCompanyId: "company-1",
    openSoulProjectId: "project-1",
    openSoulAgentId: "agent-1",
    openSoulTaskId: "task-1",
    role: "strategist",
    capability: "marketing.strategy",
    input: { objective: "Grow" },
    recipient: "strategy",
    idempotencyKey: "opensoul:task:task-1",
    deadline: null,
  };
}

function row(runId: string | null = null) {
  return {
    company_id: command().companyId,
    application_id: command().applicationId,
    opensoul_task_id: command().openSoulTaskId,
    opensoul_agent_id: command().openSoulAgentId,
    run_id: runId,
    request_sha256: "a".repeat(64),
    command: command(),
    created_at: now,
    updated_at: now,
  };
}

function fakeSql(
  handler: (statement: string, values: readonly unknown[]) => unknown[],
): Sql {
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
    handler(
      strings.join("?").replace(/\s+/g, " ").trim().toLowerCase(),
      values,
    )) as unknown as Sql;
  sql.begin = (async (
    callback: (transaction: typeof sql) => Promise<unknown>,
  ) => callback(sql)) as unknown as typeof sql.begin;
  sql.json = (value: unknown) => value as never;
  return sql;
}

describe("PostgresOpenSoulTaskStore", () => {
  it("claims a nonce once and prunes expired receipts transactionally", async () => {
    let claimed = true;
    const statements: string[] = [];
    const store = new PostgresOpenSoulTaskStore(
      fakeSql((statement) => {
        statements.push(statement);
        if (statement.startsWith("insert into opensoul_request_nonces")) {
          return claimed ? [{ nonce: "nonce" }] : [];
        }
        return [];
      }),
    );

    await expect(
      store.claimNonce(
        "opensoul",
        "11111111-1111-4111-8111-111111111111",
        "a".repeat(64),
        new Date(now.getTime() + 60_000),
      ),
    ).resolves.toBe(true);
    claimed = false;
    await expect(
      store.claimNonce(
        "opensoul",
        "11111111-1111-4111-8111-111111111111",
        "a".repeat(64),
        new Date(now.getTime() + 60_000),
      ),
    ).resolves.toBe(false);
    expect(
      statements.some((statement) => statement.startsWith("delete from")),
    ).toBe(true);
  });

  it("establishes compatible bindings and persists the normalized command", async () => {
    const statements: string[] = [];
    const store = new PostgresOpenSoulTaskStore(
      fakeSql((statement) => {
        statements.push(statement);
        if (statement.startsWith("select company_id, status")) {
          return [
            {
              company_id: command().companyId,
              status: "active",
              opensoul_application_id: null,
            },
          ];
        }
        if (statement.startsWith("insert into opensoul_company_bindings")) {
          return [{ company_id: command().companyId }];
        }
        if (statement.startsWith("insert into opensoul_agent_bindings")) {
          return [{ opensoul_agent_id: command().openSoulAgentId }];
        }
        if (statement.startsWith("insert into opensoul_tasks")) return [row()];
        return [];
      }),
    );

    await expect(store.prepareTask(command(), "a".repeat(64))).resolves.toEqual(
      expect.objectContaining({ openSoulTaskId: "task-1", runId: null }),
    );
    expect(
      statements.some((statement) =>
        statement.startsWith("update applications"),
      ),
    ).toBe(true);
  });

  it("rejects inactive, cross-company, project, company, agent, and task conflicts", async () => {
    async function prepareWith(
      application: {
        company_id: string;
        status: string;
        opensoul_application_id: string | null;
      } | null,
      emptyStage?: "company" | "agent" | "task",
    ) {
      const store = new PostgresOpenSoulTaskStore(
        fakeSql((statement) => {
          if (statement.startsWith("select company_id, status")) {
            return application ? [application] : [];
          }
          if (statement.startsWith("insert into opensoul_company_bindings")) {
            return emptyStage === "company"
              ? []
              : [{ company_id: command().companyId }];
          }
          if (statement.startsWith("insert into opensoul_agent_bindings")) {
            return emptyStage === "agent"
              ? []
              : [{ opensoul_agent_id: "agent-1" }];
          }
          if (statement.startsWith("insert into opensoul_tasks")) {
            return emptyStage === "task" ? [] : [row()];
          }
          return [];
        }),
      );
      return store.prepareTask(command(), "a".repeat(64));
    }

    await expect(prepareWith(null)).rejects.toBeInstanceOf(
      OpenSoulBindingConflictError,
    );
    await expect(
      prepareWith({
        company_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        status: "active",
        opensoul_application_id: null,
      }),
    ).rejects.toBeInstanceOf(OpenSoulBindingConflictError);
    await expect(
      prepareWith({
        company_id: command().companyId,
        status: "draft",
        opensoul_application_id: null,
      }),
    ).rejects.toBeInstanceOf(OpenSoulApplicationNotActiveError);
    await expect(
      prepareWith({
        company_id: command().companyId,
        status: "active",
        opensoul_application_id: "another-project",
      }),
    ).rejects.toBeInstanceOf(OpenSoulBindingConflictError);
    const active = {
      company_id: command().companyId,
      status: "active",
      opensoul_application_id: command().openSoulProjectId,
    };
    for (const stage of ["company", "agent", "task"] as const) {
      await expect(prepareWith(active, stage)).rejects.toBeInstanceOf(
        OpenSoulBindingConflictError,
      );
    }
  });

  it("normalizes unique binding violations without swallowing other errors", async () => {
    const unique = Object.assign(new Error("duplicate"), { code: "23505" });
    const uniqueSql = fakeSql(() => []);
    uniqueSql.begin = (async () => {
      throw unique;
    }) as unknown as typeof uniqueSql.begin;
    await expect(
      new PostgresOpenSoulTaskStore(uniqueSql).prepareTask(
        command(),
        "a".repeat(64),
      ),
    ).rejects.toBeInstanceOf(OpenSoulBindingConflictError);

    const unavailableSql = fakeSql(() => []);
    unavailableSql.begin = (async () => {
      throw new Error("database unavailable");
    }) as unknown as typeof unavailableSql.begin;
    await expect(
      new PostgresOpenSoulTaskStore(unavailableSql).prepareTask(
        command(),
        "a".repeat(64),
      ),
    ).rejects.toThrow("database unavailable");
  });

  it("attaches, reads, and lists pending task mappings", async () => {
    let attachSucceeds = true;
    const store = new PostgresOpenSoulTaskStore(
      fakeSql((statement) => {
        if (statement.startsWith("update opensoul_tasks")) {
          return attachSucceeds ? [row("run-1")] : [];
        }
        if (
          statement.includes("where company_id =") &&
          statement.includes("opensoul_task_id")
        ) {
          return [row("run-1")];
        }
        if (statement.includes("where run_id is null")) return [row()];
        return [];
      }),
    );

    await expect(
      store.attachRun(command().companyId, "task-1", "run-1"),
    ).resolves.toEqual(expect.objectContaining({ runId: "run-1" }));
    await expect(store.getTask(command().companyId, "task-1")).resolves.toEqual(
      expect.objectContaining({ openSoulTaskId: "task-1" }),
    );
    await expect(store.listPending(900)).resolves.toEqual([
      expect.objectContaining({ runId: null }),
    ]);
    attachSucceeds = false;
    await expect(
      store.attachRun(command().companyId, "task-1", "run-2"),
    ).rejects.toBeInstanceOf(OpenSoulBindingConflictError);
  });

  it("finds only idempotent runs with identical canonical input", async () => {
    let input: unknown = { objective: "Grow" };
    let found = true;
    const store = new PostgresOpenSoulTaskStore(
      fakeSql((statement) =>
        statement.startsWith("select r.id, r.input") && found
          ? [
              {
                id: "run-1",
                input,
                role: command().role,
                requested_by_kind: "service",
                requested_by_id: `opensoul:${command().openSoulAgentId}`,
                recipient: command().recipient,
              },
            ]
          : [],
      ),
    );
    await expect(store.findRunId(command())).resolves.toBe("run-1");
    input = { objective: "Different" };
    await expect(store.findRunId(command())).rejects.toBeInstanceOf(
      OpenSoulBindingConflictError,
    );
    input = command().input;
    const mismatched = { ...command(), role: "creative" };
    await expect(store.findRunId(mismatched)).rejects.toBeInstanceOf(
      OpenSoulBindingConflictError,
    );
    found = false;
    await expect(store.findRunId(command())).resolves.toBeNull();
  });

  it("maps progress, evidence, and decimal-safe cost totals", async () => {
    const store = new PostgresOpenSoulTaskStore(
      fakeSql((statement) => {
        if (statement.startsWith("select kind, sequence")) {
          return [
            {
              kind: "progress",
              sequence: "2",
              payload: { stage: "draft" },
              created_at: now,
            },
          ];
        }
        if (statement.startsWith("select id, source")) {
          return [
            {
              id: "evidence-1",
              source: "pagespeed",
              content_sha256: "b".repeat(64),
              observed_at: now,
            },
          ];
        }
        if (
          statement.startsWith("select coalesce(sum(estimated_cost_micros)")
        ) {
          return [
            {
              estimated_cost_micros: "9007199254740993",
              actual_cost_micros: "12",
            },
          ];
        }
        return [];
      }),
    );

    await expect(store.listProgress("run-1")).resolves.toEqual([
      {
        kind: "progress",
        sequence: 2,
        payload: { stage: "draft" },
        createdAt: now.toISOString(),
      },
    ]);
    await expect(
      store.listEvidence(command().applicationId, "run-1"),
    ).resolves.toEqual([
      expect.objectContaining({
        id: "evidence-1",
        observedAt: now.toISOString(),
      }),
    ]);
    await expect(
      store.getAccounting(command().applicationId, "run-1"),
    ).resolves.toEqual({
      estimatedCostMicros: "9007199254740993",
      actualCostMicros: "12",
    });
  });

  it("returns safe empty defaults", async () => {
    const store = new PostgresOpenSoulTaskStore(fakeSql(() => []));
    await expect(
      store.getTask(command().companyId, "missing"),
    ).resolves.toBeNull();
    await expect(store.listPending(0)).resolves.toEqual([]);
    await expect(store.findRunId(command())).resolves.toBeNull();
    await expect(
      store.getAccounting(command().applicationId, "run-1"),
    ).resolves.toEqual({
      estimatedCostMicros: "0",
      actualCostMicros: "0",
    });
  });
});
