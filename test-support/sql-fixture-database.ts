import type { DatabaseClient } from "../packages/db/src/index.js";

/** Provide only the SQL handle owned by the test. */
export function sqlFixtureDatabase(sql: DatabaseClient["sql"]): DatabaseClient {
  return {
    sql,
    get db(): never {
      throw new Error("Unexpected ORM access in SQL fixture");
    },
    get pool(): never {
      throw new Error("Unexpected pool access in SQL fixture");
    },
    // The test that provided the SQL client owns its lifetime.
    close: () => Promise.resolve(),
  };
}
