import { describe, expect, it } from "vitest";
import {
  CreateApplicationRequestSchema,
  MoneyMicrosSchema,
  ApplicationIdSchema,
} from "@lantern/contracts";
import type { DatabaseClient } from "../src/client.js";
import {
  PostgresApplicationStore,
  ApplicationConflictError,
} from "../src/application-store.js";

const applicationId = ApplicationIdSchema.parse(
  "a1111111-1111-4111-8111-111111111111",
);
const now = new Date("2026-08-31T00:00:00.000Z");
const configuration = {
  publicHost: null,
  locale: "en",
  productSummary: "A configurable application.",
  analytics: { ga4PropertyId: null, searchConsoleSiteUrl: null },
  contentPolicy: { allowedTopics: [], forbiddenTopics: [] },
};
const createInput = CreateApplicationRequestSchema.parse({
  slug: "third-app",
  name: "Third App",
  monthlyLimitMicros: "42000000",
  configuration,
});

function taggedSql(
  handler: (statement: string, values: readonly unknown[]) => Promise<unknown>,
): DatabaseClient["sql"] {
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
    handler(
      strings.join("?").toLowerCase(),
      values,
    )) as unknown as DatabaseClient["sql"];
  sql.json = ((value: unknown) => value) as typeof sql.json;
  return sql;
}

describe("PostgresApplicationStore", () => {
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
    sql.begin = async (callback) => {
      const transaction = taggedSql(async (statement) => {
        statements.push(statement);
        if (statement.includes("insert into applications")) {
          return [{ created_at: now, updated_at: now }];
        }
        return [];
      });
      // postgres.js exposes a highly generic callback result at this fake boundary.
      // eslint-disable-next-line @typescript-eslint/no-unsafe-return
      return callback(transaction);
    };

    const created = await new PostgresApplicationStore(sql).create(createInput);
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
    duplicateSql.begin = async () =>
      Promise.reject(Object.assign(new Error("duplicate"), { code: "23505" }));
    await expect(
      new PostgresApplicationStore(duplicateSql).create(createInput),
    ).rejects.toBeInstanceOf(ApplicationConflictError);

    const failedSql = taggedSql(async () => []);
    failedSql.begin = async () => Promise.reject(new Error("database offline"));
    await expect(
      new PostgresApplicationStore(failedSql).create(createInput),
    ).rejects.toThrow("database offline");
  });

  it("fails when an insert unexpectedly returns no application", async () => {
    const sql = taggedSql(async () => []);
    sql.begin = async (callback) => {
      // postgres.js exposes a highly generic callback result at this fake boundary.
      // eslint-disable-next-line @typescript-eslint/no-unsafe-return
      return callback(taggedSql(async () => []));
    };
    await expect(
      new PostgresApplicationStore(sql).create(createInput),
    ).rejects.toThrow(/no record/);
  });

  it("updates configuration, controls, and the matching application budget", async () => {
    const sql = taggedSql(async (statement) => {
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
});
