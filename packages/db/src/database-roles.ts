import type { Sql } from "postgres";

export const lanternDatabaseRoles = [
  "lantern_api",
  "lantern_worker",
  "lantern_dashboard",
] as const;

export type LanternDatabaseRole = (typeof lanternDatabaseRoles)[number];
export type LanternDatabaseRolePasswords = Record<LanternDatabaseRole, string>;

/**
 * Creates or rotates fixed, non-privileged runtime principals and reapplies
 * their grants. The caller is the migration identity and therefore owns the
 * schema; runtime services never receive role-management privileges.
 */
export async function provisionDatabaseRoles(
  sql: Sql,
  passwords: LanternDatabaseRolePasswords,
  mnemonSchema = "mnemon_lantern",
): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(mnemonSchema)) {
    throw new Error("Invalid Mnemon schema name");
  }
  const mnemon = `"${mnemonSchema}"`;
  await sql.begin(async (transaction) => {
    for (const role of lanternDatabaseRoles) {
      const [{ statement }] = await transaction<[{ statement: string }]>`
        SELECT CASE
          WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${role}::text)
            THEN format('ALTER ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION', ${role}::text, ${passwords[role]}::text)
          ELSE format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION', ${role}::text, ${passwords[role]}::text)
        END AS statement
      `;
      await transaction.unsafe(statement);
    }

    await transaction.unsafe("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
    const [{ statement: connectGrant }] = await transaction<
      [{ statement: string }]
    >`
      SELECT format(
        'GRANT CONNECT ON DATABASE %I TO lantern_api, lantern_worker, lantern_dashboard',
        current_database()
      ) AS statement
    `;
    await transaction.unsafe(connectGrant);
    await transaction.unsafe(
      "GRANT USAGE ON SCHEMA public TO lantern_api, lantern_worker, lantern_dashboard",
    );
    await transaction.unsafe(
      "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO lantern_api, lantern_worker",
    );
    await transaction.unsafe(
      "GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO lantern_api, lantern_worker",
    );
    await transaction.unsafe(
      "GRANT SELECT ON ALL TABLES IN SCHEMA public TO lantern_dashboard",
    );
    await transaction.unsafe(
      "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lantern_api, lantern_worker",
    );
    await transaction.unsafe(
      "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO lantern_api, lantern_worker",
    );
    await transaction.unsafe(
      "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO lantern_dashboard",
    );

    await transaction.unsafe(
      "GRANT USAGE ON SCHEMA pgboss TO lantern_api, lantern_worker",
    );
    await transaction.unsafe(
      "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO lantern_api, lantern_worker",
    );
    await transaction.unsafe(
      "GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA pgboss TO lantern_api, lantern_worker",
    );
    await transaction.unsafe(
      "ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lantern_api, lantern_worker",
    );
    await transaction.unsafe(
      "ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO lantern_api, lantern_worker",
    );
    await transaction.unsafe(
      `GRANT USAGE ON SCHEMA ${mnemon} TO lantern_api, lantern_worker`,
    );
    await transaction.unsafe(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${mnemon} TO lantern_api, lantern_worker`,
    );
    await transaction.unsafe(
      `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA ${mnemon} TO lantern_api, lantern_worker`,
    );
    await transaction.unsafe(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA ${mnemon} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lantern_api, lantern_worker`,
    );
    await transaction.unsafe(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA ${mnemon} GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO lantern_api, lantern_worker`,
    );
  });
}
