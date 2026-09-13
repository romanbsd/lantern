import type { Sql, TransactionSql } from "postgres";

/**
 * Refuses a pool-level handle where a transaction is required.
 *
 * A share lock or an advisory transaction lock taken through a pool connection
 * is released as soon as the statement that took it returns, and a
 * multi-statement write through one loses the atomicity it was written for —
 * but the type cannot say so here. Several helpers take `Sql | TransactionSql`
 * because sibling stores in other slices still pass a handle they type as a
 * pool connection, so the guarantee is enforced where the type cannot refuse
 * it: a transaction handle is the only one that can open a savepoint, which is
 * the inverse of the `begin` a pool connection opens.
 */
export function requireTransactionHandle(
  sql: Sql | TransactionSql,
  operation: string,
): asserts sql is TransactionSql {
  if (typeof (sql as Partial<TransactionSql>).savepoint !== "function") {
    throw new Error(`${operation} requires a transaction handle`);
  }
}
