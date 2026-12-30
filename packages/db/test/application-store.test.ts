import { vi } from "vitest";
import { describe, expect, it } from "vitest";
import {
  ApplicationConfigurationSchema,
  CreateApplicationRequestSchema,
  MoneyMicrosSchema,
  ApplicationIdSchema,
} from "@lantern/contracts";
import type { DatabaseClient } from "../src/client.js";
import {
  PostgresApplicationStore,
  ApplicationConflictError,
  ApplicationHostConflictError,
  ApplicationReadinessError,
} from "../src/application-store.js";

const applicationId = ApplicationIdSchema.parse(
  "a1111111-1111-4111-8111-111111111111",
);
const now = new Date("2026-08-31T00:00:00.000Z");
const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "A configurable application.",
});
const createInput = CreateApplicationRequestSchema.parse({
  slug: "third-app",
  name: "Third App",
  monthlyLimitMicros: "42000000",
  configuration,
});
const readyConfiguration = ApplicationConfigurationSchema.parse({
  productSummary: "A ready web application.",
  platforms: ["web"],
  locales: { primary: "en", supported: ["en"] },
  hosts: { primary: "third.example.org", additional: [] },
  lifecycleStage: "growth",
  goals: [
    {
      slug: "grow",
      title: "Grow",
      description: "Grow qualified acquisition.",
    },
  ],
  policyVersions: { product: "v1" },
  rolePackVersions: { marketing: "v1" },
});

function operatorRow(configurationValue: unknown, status = "draft") {
  return {
    id: applicationId,
    slug: "third-app",
    name: "Third App",
    status,
    default_monthly_budget_micros: "42000000",
    timezone: "UTC",
    created_at: now,
    updated_at: now,
    external_actions_enabled: false,
    model_actions_enabled: false,
    publishing_enabled: false,
    configuration: configurationValue,
  };
}

function taggedSql(
  handler: (statement: string, values: readonly unknown[]) => Promise<unknown>,
): DatabaseClient["sql"] {
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
    handler(
      strings.join("?").toLowerCase(),
      values,
    )) as unknown as DatabaseClient["sql"];
  sql.json = ((value: unknown) => value) as typeof sql.json;
  sql.begin = (async (
    callback: (transaction: typeof sql) => Promise<unknown>,
  ) => {
    return callback(sql);
  }) as unknown as typeof sql.begin;
  return sql;
}

describe("PostgresApplicationStore", () => {
  it("resolves the authoritative company scope for one application", async () => {
    const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const sql = taggedSql(async (statement, values) => {
      expect(statement).toContain("select company_id::text");
      expect(values).toEqual([applicationId]);
      return [{ company_id: companyId }];
    });
    const store = new PostgresApplicationStore(sql);

    await expect(store.companyId(applicationId)).resolves.toBe(companyId);
    await expect(
      new PostgresApplicationStore(taggedSql(async () => [])).companyId(
        applicationId,
      ),
    ).resolves.toBeNull();
  });

  it("maps persisted applications to the shared operator contract", async () => {
    const sql = taggedSql(async (statement) => {
      expect(statement).toContain("select p.id::text");
      return [
        {
          id: applicationId,
          slug: "third-app",
          name: "Third App",
          status: "draft",
          default_monthly_budget_micros: "42000000",
          timezone: "UTC",
          created_at: now,
          updated_at: now,
          external_actions_enabled: false,
          model_actions_enabled: false,
          publishing_enabled: false,
          configuration,
        },
      ];
    });
    await expect(new PostgresApplicationStore(sql).list()).resolves.toEqual([
      expect.objectContaining({
        id: applicationId,
        slug: "third-app",
        defaultMonthlyBudgetMicros: "42000000",
        controls: {
          externalActionsEnabled: false,
          modelActionsEnabled: false,
          publishingEnabled: false,
        },
      }),
    ]);
  });

  it("creates the application, configuration, controls, and budget in one transaction", async () => {
    const statements: string[] = [];
    const sql = taggedSql(async () => []);
    sql.begin = (async (
      callback: (transaction: typeof sql) => Promise<unknown>,
    ) => {
      const transaction = taggedSql(async (statement) => {
        statements.push(statement);
        if (statement.includes("insert into applications")) {
          return [{ created_at: now, updated_at: now }];
        }
        return [];
      });

      return callback(transaction);
    }) as unknown as typeof sql.begin;

    const created = await new PostgresApplicationStore(sql).create(
      createInput,
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );
    expect(created).toMatchObject({
      slug: "third-app",
      status: "draft",
      defaultMonthlyBudgetMicros: "42000000",
      configuration,
      controls: {
        externalActionsEnabled: false,
        modelActionsEnabled: false,
        publishingEnabled: false,
      },
    });
    expect(
      statements.filter((statement) => statement.includes("insert into")),
    ).toHaveLength(4);
  });

  it("maps unique violations to a domain conflict and preserves other failures", async () => {
    const duplicateSql = taggedSql(async () => []);
    vi.spyOn(duplicateSql, "begin").mockRejectedValue(
      Object.assign(new Error("duplicate"), { code: "23505" }),
    );
    await expect(
      new PostgresApplicationStore(duplicateSql).create(
        createInput,
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      ),
    ).rejects.toBeInstanceOf(ApplicationConflictError);

    const failedSql = taggedSql(async () => []);
    vi.spyOn(failedSql, "begin").mockRejectedValue(
      new Error("database offline"),
    );
    await expect(
      new PostgresApplicationStore(failedSql).create(
        createInput,
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      ),
    ).rejects.toThrow("database offline");
  });

  it("fails when an insert unexpectedly returns no application", async () => {
    const sql = taggedSql(async () => []);
    sql.begin = (async (
      callback: (transaction: typeof sql) => Promise<unknown>,
    ) => {
      return callback(taggedSql(async () => []));
    }) as unknown as typeof sql.begin;
    await expect(
      new PostgresApplicationStore(sql).create(
        createInput,
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      ),
    ).rejects.toThrow(/no record/);
  });

  it("updates configuration, controls, and the matching application budget", async () => {
    const sql = taggedSql(async (statement) => {
      if (statement.includes("select status from applications")) {
        return [{ status: "draft" }];
      }
      if (statement.includes("update application_configurations")) {
        return [{ configuration }];
      }
      if (statement.includes("update application_controls")) {
        return [
          {
            external_actions_enabled: true,
            model_actions_enabled: false,
            publishing_enabled: true,
          },
        ];
      }
      if (statement.includes("with updated_application as")) {
        return [{ monthly_limit_micros: "99000000" }];
      }
      return [];
    });
    const store = new PostgresApplicationStore(sql);

    await expect(
      store.updateConfiguration(applicationId, configuration),
    ).resolves.toEqual(configuration);
    await expect(
      store.updateControls(
        applicationId,
        { externalActionsEnabled: true, publishingEnabled: true },
        "operator-1",
      ),
    ).resolves.toEqual({
      externalActionsEnabled: true,
      modelActionsEnabled: false,
      publishingEnabled: true,
    });
    await expect(
      store.updateBudgetLimit(
        applicationId,
        MoneyMicrosSchema.parse("99000000"),
      ),
    ).resolves.toBe("99000000");
  });

  it("returns null when an update targets a missing application", async () => {
    const store = new PostgresApplicationStore(taggedSql(async () => []));
    await expect(
      store.updateConfiguration(applicationId, configuration),
    ).resolves.toBeNull();
    await expect(
      store.updateControls(
        applicationId,
        { publishingEnabled: true },
        "operator-1",
      ),
    ).resolves.toBeNull();
    await expect(
      store.updateBudgetLimit(applicationId, MoneyMicrosSchema.parse("1")),
    ).resolves.toBeNull();
  });

  it("does not let a profile edit invalidate an active application", async () => {
    const sql = taggedSql(async (statement) =>
      statement.includes("select status from applications")
        ? [{ status: "active" }]
        : [],
    );
    await expect(
      new PostgresApplicationStore(sql).updateConfiguration(
        applicationId,
        configuration,
      ),
    ).rejects.toBeInstanceOf(ApplicationReadinessError);
  });

  it("activates a ready application in one locked transaction", async () => {
    const statements: string[] = [];
    const sql = taggedSql(async () => []);
    sql.begin = (async (
      callback: (transaction: typeof sql) => Promise<unknown>,
    ) => {
      const transaction = taggedSql(async (statement) => {
        statements.push(statement);
        if (statement.includes("from applications p")) {
          return [operatorRow(readyConfiguration)];
        }
        if (statement.includes("select app.id::text")) return [];
        if (statement.includes("update applications")) {
          return [{ updated_at: new Date("2026-09-01T00:00:00.000Z") }];
        }
        return [];
      });

      return callback(transaction);
    }) as unknown as typeof sql.begin;

    await expect(
      new PostgresApplicationStore(sql).transitionLifecycle(
        applicationId,
        "activate",
      ),
    ).resolves.toMatchObject({ status: "active" });
    expect(
      statements.some((statement) => statement.includes("for update of p")),
    ).toBe(true);
    expect(
      statements.some((statement) =>
        statement.includes("pg_advisory_xact_lock"),
      ),
    ).toBe(true);
  });

  it("returns exact readiness failures without changing application status", async () => {
    let updated = false;
    const sql = taggedSql(async () => []);
    sql.begin = (async (
      callback: (transaction: typeof sql) => Promise<unknown>,
    ) => {
      const transaction = taggedSql(async (statement) => {
        if (statement.includes("from applications p")) {
          return [operatorRow(configuration)];
        }
        if (statement.includes("update applications")) updated = true;
        return [];
      });

      return callback(transaction);
    }) as unknown as typeof sql.begin;

    const transition = new PostgresApplicationStore(sql).transitionLifecycle(
      applicationId,
      "activate",
    );
    await expect(transition).rejects.toMatchObject({
      name: "ApplicationReadinessError",
      readiness: {
        target: "activation",
        ready: false,
        issues: expect.arrayContaining([
          expect.objectContaining({ code: "activation.platform.missing" }),
          expect.objectContaining({ code: "activation.host.primaryMissing" }),
        ]),
      },
    } satisfies Partial<ApplicationReadinessError>);
    expect(updated).toBe(false);
  });

  it("rejects activation when another active application owns the host", async () => {
    const sql = taggedSql(async () => []);
    sql.begin = (async (
      callback: (transaction: typeof sql) => Promise<unknown>,
    ) => {
      const transaction = taggedSql(async (statement) => {
        if (statement.includes("from applications p")) {
          return [operatorRow(readyConfiguration)];
        }
        if (statement.includes("select app.id::text")) {
          return [{ id: "b1111111-1111-4111-8111-111111111111" }];
        }
        return [];
      });

      return callback(transaction);
    }) as unknown as typeof sql.begin;

    await expect(
      new PostgresApplicationStore(sql).transitionLifecycle(
        applicationId,
        "activate",
      ),
    ).rejects.toBeInstanceOf(ApplicationHostConflictError);
  });
});
