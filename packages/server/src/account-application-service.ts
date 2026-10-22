import {
  AccountApplicationCreateRequestSchema,
  AccountApplicationSchema,
  AccountApplicationSummaryUpdateSchema,
  type AccountApplication,
  type AccountApplicationCreateRequest,
} from "@lantern/contracts";
import {
  AccountApplicationConflictError,
  AccountApplicationNotEditableError,
  AccountApplicationNotFoundError,
  AccountApplicationWorkspaceMissingError,
  type PostgresAccountApplicationStore,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";

export type AccountApplicationStore = Pick<
  PostgresAccountApplicationStore,
  "list" | "get" | "create" | "updateSummary"
>;

export class AccountApplicationService {
  constructor(
    private readonly store: AccountApplicationStore,
    private readonly logger: LanternLogger,
  ) {}

  async list(userId: string): Promise<readonly AccountApplication[]> {
    return (await this.store.list(validateUserId(userId))).map((application) =>
      AccountApplicationSchema.parse(application),
    );
  }

  async get(
    userId: string,
    applicationId: string,
  ): Promise<AccountApplication> {
    return AccountApplicationSchema.parse(
      await this.store.get(
        validateUserId(userId),
        validateApplicationId(applicationId),
      ),
    );
  }

  async create(
    userId: string,
    rawInput: unknown,
  ): Promise<{ application: AccountApplication; replayed: boolean }> {
    const id = validateUserId(userId);
    let input: AccountApplicationCreateRequest;
    try {
      input = AccountApplicationCreateRequestSchema.parse(rawInput);
    } catch (error) {
      this.logger.warn(
        {
          eventType: "account.application_create_rejected",
          actor: { kind: "human", id },
          err: normalizeError(error),
        },
        "Private account application request rejected",
      );
      throw error;
    }
    try {
      const result = await this.store.create(id, input);
      if (!result.replayed)
        this.logger.info(
          {
            eventType: "account.application_created",
            actor: { kind: "human", id },
            applicationId: result.application.id,
          },
          "Private account application created",
        );
      return {
        application: AccountApplicationSchema.parse(result.application),
        replayed: result.replayed,
      };
    } catch (error) {
      const expected =
        error instanceof AccountApplicationConflictError ||
        error instanceof AccountApplicationWorkspaceMissingError;
      const fields = {
        eventType: expected
          ? "account.application_create_rejected"
          : "account.application_create_failed",
        actor: { kind: "human" as const, id },
        requestId: input.requestId,
        err: normalizeError(error),
      };
      if (expected)
        this.logger.warn(
          fields,
          "Private account application request rejected",
        );
      else
        this.logger.error(
          fields,
          "Private account application creation failed",
        );
      throw error;
    }
  }

  async updateSummary(
    userId: string,
    applicationId: string,
    rawInput: unknown,
  ): Promise<AccountApplication> {
    const id = validateUserId(userId);
    const appId = validateApplicationId(applicationId);
    let productSummary: string;
    try {
      ({ productSummary } =
        AccountApplicationSummaryUpdateSchema.parse(rawInput));
    } catch (error) {
      this.logger.warn(
        {
          eventType: "account.application_summary_update_rejected",
          actor: { kind: "human", id },
          applicationId: appId,
          err: normalizeError(error),
        },
        "Private account application summary request rejected",
      );
      throw error;
    }
    try {
      const application = AccountApplicationSchema.parse(
        await this.store.updateSummary(id, appId, productSummary),
      );
      this.logger.info(
        {
          eventType: "account.application_summary_updated",
          actor: { kind: "human", id },
          applicationId: appId,
        },
        "Private account application summary updated",
      );
      return application;
    } catch (error) {
      const expected =
        error instanceof AccountApplicationNotFoundError ||
        error instanceof AccountApplicationNotEditableError;
      const fields = {
        eventType: expected
          ? "account.application_summary_update_rejected"
          : "account.application_summary_update_failed",
        actor: { kind: "human" as const, id },
        applicationId: appId,
        err: normalizeError(error),
      };
      if (expected)
        this.logger.warn(fields, "Private account application update rejected");
      else
        this.logger.error(
          fields,
          "Private account application summary update failed",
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

function validateApplicationId(value: string): string {
  return AccountApplicationSchema.shape.id.parse(value);
}
