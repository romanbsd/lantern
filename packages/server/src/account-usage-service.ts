import {
  AccountUsageQuerySchema,
  AccountUsageResponseSchema,
  type AccountUsageResponse,
} from "@lantern/contracts";
import {
  AccountUsageNotFoundError,
  type PostgresModelUsageStore,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";

export type AccountUsageReader = Pick<
  PostgresModelUsageStore,
  "readForAccount"
>;

export class AccountUsageQueryError extends Error {
  override readonly name = "AccountUsageQueryError";
}

export class AccountUsageService {
  constructor(
    private readonly store: AccountUsageReader,
    private readonly logger: LanternLogger,
  ) {}

  async getUsage(
    userId: string,
    rawQuery: unknown,
  ): Promise<AccountUsageResponse> {
    const ownerId = validateUserId(userId);
    let query: ReturnType<typeof AccountUsageQuerySchema.parse>;
    try {
      query = AccountUsageQuerySchema.parse(rawQuery);
    } catch {
      this.logger.warn(
        {
          eventType: "account.usage_read_rejected",
          actor: { kind: "human", id: ownerId },
          errorCode: "invalid_query",
        },
        "Private account usage query rejected",
      );
      throw new AccountUsageQueryError("Invalid account usage query");
    }

    try {
      const response = await this.store.readForAccount(
        ownerId,
        query.applicationId,
      );
      if (!response) {
        this.logger.warn(
          {
            eventType: "account.usage_read_rejected",
            actor: { kind: "human", id: ownerId },
            ...(query.applicationId
              ? { applicationId: query.applicationId }
              : {}),
            errorCode: "not_found",
          },
          "Private account usage scope not found",
        );
        throw new AccountUsageNotFoundError();
      }
      return AccountUsageResponseSchema.parse(response);
    } catch (error) {
      if (error instanceof AccountUsageNotFoundError) throw error;
      this.logger.error(
        {
          eventType: "account.usage_read_failed",
          actor: { kind: "human", id: ownerId },
          err: normalizeError(error),
        },
        "Private account usage read failed",
      );
      throw error;
    }
  }
}

function validateUserId(value: string): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 255 ||
    value.trim() !== value
  )
    throw new Error("InvalidAccountUserId");
  return value;
}
