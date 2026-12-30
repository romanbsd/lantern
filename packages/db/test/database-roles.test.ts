import type { Sql } from "postgres";
import { describe, expect, it, vi } from "vitest";
import {
  lanternDatabaseRoles,
  provisionDatabaseRoles,
} from "../src/database-roles.js";

describe("database role provisioning", () => {
  it("parameterizes every password and reapplies least-privilege grants", async () => {
    const taggedValues: unknown[][] = [];
    const unsafe = vi
      .fn<(input: Record<string, unknown>) => Promise<never[]>>()
      .mockResolvedValue([]);
    const transaction = Object.assign(
      async (_strings: TemplateStringsArray, ...values: unknown[]) => {
        taggedValues.push(values);
        return [
          {
            statement:
              values.length > 0
                ? `role-ddl:${String(values[0])}`
                : "database-connect-grant",
          },
        ];
      },
      { unsafe },
    );
    const sql = {
      begin: async (callback: (value: typeof transaction) => Promise<void>) =>
        callback(transaction),
    } as unknown as Sql;
    const passwords = {
      lantern_api: "api-password-marker",
      lantern_worker: "worker-password-marker",
      lantern_dashboard: "dashboard-password-marker",
    };

    await provisionDatabaseRoles(sql, passwords);

    expect(taggedValues).toHaveLength(lanternDatabaseRoles.length + 1);
    for (const [index, role] of lanternDatabaseRoles.entries()) {
      expect(taggedValues[index]).toContain(role);
      expect(taggedValues[index]).toContain(passwords[role]);
    }
    const statements = unsafe.mock.calls.map(([statement]) =>
      String(statement),
    );
    expect(statements).toEqual(
      expect.arrayContaining([
        "REVOKE CREATE ON SCHEMA public FROM PUBLIC",
        "GRANT SELECT ON ALL TABLES IN SCHEMA public TO lantern_dashboard",
        "GRANT USAGE ON SCHEMA pgboss TO lantern_api, lantern_worker",
        "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO lantern_api, lantern_worker",
        'GRANT USAGE ON SCHEMA "mnemon_lantern" TO lantern_api, lantern_worker',
        'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "mnemon_lantern" TO lantern_api, lantern_worker',
      ]),
    );
    expect(statements.join("\n")).not.toContain("password-marker");
  });
});
