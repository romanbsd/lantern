import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryHistoryQuerySchema,
  BilledToolRecoveryHistorySchema,
  BilledToolRecoveryReceiptSchema,
} from "@lantern/contracts";
import type { Sql } from "postgres";

export class BilledToolRecoveryHistoryNotFoundError extends Error {
  override readonly name = "BilledToolRecoveryHistoryNotFoundError";
}

/** Immutable receipt facts only. Absence is never authority to release/replay. */
export class PostgresBilledToolRecoveryHistoryStore {
  constructor(private readonly sql: Sql) {}

  async list(rawApplicationId: string, rawQuery: unknown = {}) {
    const applicationId =
      BilledToolRecoveryApplicationIdSchema.parse(rawApplicationId);
    const query = BilledToolRecoveryHistoryQuerySchema.parse(rawQuery);
    return this.sql.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        const [app] =
          await tx`SELECT id FROM applications WHERE id = ${applicationId}`;
        if (!app)
          throw new BilledToolRecoveryHistoryNotFoundError(
            "Application or cursor not found",
          );
        if (query.cursor) {
          const [anchor] =
            await tx`SELECT request_id FROM billed_tool_recoveries
          WHERE application_id = ${applicationId} AND request_id = ${query.cursor}`;
          if (!anchor)
            throw new BilledToolRecoveryHistoryNotFoundError(
              "Application or cursor not found",
            );
        }
        const rows = await tx<
          {
            request_id: string;
            billed_tool_call_id: string;
            reservation_id: string;
            receipt: unknown;
          }[]
        >`
        SELECT request_id::text, billed_tool_call_id::text, reservation_id::text, receipt
        FROM billed_tool_recoveries WHERE application_id = ${applicationId}
        ${query.requestId ? tx`AND request_id = ${query.requestId}` : tx``}
        ${query.billedToolCallId ? tx`AND billed_tool_call_id = ${query.billedToolCallId}` : tx``}
        ${
          query.cursor
            ? tx`AND (created_at, request_id) <
          (SELECT created_at, request_id FROM billed_tool_recoveries
            WHERE application_id = ${applicationId} AND request_id = ${query.cursor})`
            : tx``
        }
        ORDER BY created_at DESC, request_id DESC LIMIT ${query.limit + 1}`;
        const items = rows.slice(0, query.limit).map((row) => {
          const parsed = BilledToolRecoveryReceiptSchema.safeParse(row.receipt);
          if (!parsed.success)
            throw new Error("Stored recovery receipt is invalid", {
              cause: parsed.error,
            });
          const receipt = parsed.data;
          if (
            receipt.applicationId !== applicationId ||
            receipt.requestId !== row.request_id ||
            receipt.billedToolCallId !== row.billed_tool_call_id ||
            receipt.reservationId !== row.reservation_id
          )
            throw new Error("Stored recovery receipt identity mismatch");
          return receipt;
        });
        const [clock] = await tx<
          { now: Date }[]
        >`SELECT clock_timestamp() AS now`;
        if (!clock) throw new Error("Recovery history clock unavailable");
        return BilledToolRecoveryHistorySchema.parse({
          applicationId,
          items,
          readCompletedAt: clock.now.toISOString(),
          nextCursor:
            rows.length > query.limit ? items.at(-1)?.requestId : null,
          dispatchPermissionGranted: false,
        });
      },
    );
  }
}
