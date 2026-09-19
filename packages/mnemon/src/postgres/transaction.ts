import type { Pool, PoolClient } from "pg";

import { MnemonDatabaseError, MnemonError } from "../errors.js";

export function wrapDatabaseError(error: unknown): MnemonDatabaseError {
  if (error instanceof MnemonDatabaseError) {
    return error;
  }
  const err =
    error && typeof error === "object"
      ? (error as { message?: string; code?: string })
      : {};
  return new MnemonDatabaseError("database operation failed", {
    cause: error,
    code: typeof err.code === "string" ? err.code : undefined,
  });
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  let client: PoolClient | undefined;
  let destroyClient = false;
  let phase: "connect" | "transaction" | "commit" = "connect";
  try {
    client = await pool.connect();
    phase = "transaction";
    await client.query("BEGIN");
    const result = await fn(client);
    phase = "commit";
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (!client) {
      throw wrapDatabaseError(error);
    }
    if (phase === "commit") destroyClient = true;
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      destroyClient = true;
      const wrapped = wrapDatabaseError(error);
      (
        wrapped as MnemonDatabaseError & { rollbackError?: unknown }
      ).rollbackError = rollbackError;
      throw wrapped;
    }
    if (
      error instanceof MnemonError &&
      !(error instanceof MnemonDatabaseError)
    ) {
      throw error;
    }
    throw wrapDatabaseError(error);
  } finally {
    client?.release(destroyClient);
  }
}
