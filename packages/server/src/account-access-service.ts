import { AccountWorkspaceSchema } from "@lantern/contracts";
import type { PostgresAccountAccessStore } from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import { z } from "zod";

export type AccountAccessStore = Pick<
  PostgresAccountAccessStore,
  | "getWorkspace"
  | "provisionWorkspace"
  | "setPlatformOperatorGrant"
  | "hasPlatformOperatorGrant"
>;

export class AccountAccessService {
  constructor(
    private readonly store: AccountAccessStore,
    private readonly logger: LanternLogger,
  ) {}

  async getWorkspace(userId: string) {
    const id = validateOpaqueId(userId);
    const workspace = await this.store.getWorkspace(id);
    return workspace
      ? AccountWorkspaceSchema.parse({ schemaVersion: "1.0.0", ...workspace })
      : null;
  }

  async provisionWorkspace(userId: string) {
    const id = validateOpaqueId(userId);
    try {
      const result = await this.store.provisionWorkspace(id);
      if (result.created) {
        this.logger.info(
          {
            eventType: "account.workspace_created",
            companyId: result.workspace.companyId,
            actor: { kind: "human", id },
          },
          "Account workspace provisioned",
        );
      }
      return {
        workspace: AccountWorkspaceSchema.parse({
          schemaVersion: "1.0.0",
          ...result.workspace,
        }),
        created: result.created,
      };
    } catch (error) {
      this.logger.error(
        {
          eventType: "account.workspace_provision_failed",
          actor: { kind: "human", id },
          err: normalizeError(error),
        },
        "Account workspace provisioning failed",
      );
      throw error;
    }
  }

  async hasPlatformOperatorGrant(userId: string): Promise<boolean> {
    return this.store.hasPlatformOperatorGrant(validateOpaqueId(userId));
  }

  async setPlatformOperatorGrant(input: unknown): Promise<boolean> {
    let parsed: { userId: string; grant: boolean; reason: string };
    try {
      parsed = z
        .object({ userId: z.string(), grant: z.boolean(), reason: z.string() })
        .strict()
        .parse(input);
      parsed.userId = validateOpaqueId(parsed.userId);
      parsed.reason = validateReason(parsed.reason);
    } catch (error) {
      this.logger.warn(
        {
          eventType: "account.platform_operator_grant_rejected",
          err: normalizeError(error),
        },
        "Platform operator grant request rejected",
      );
      throw error;
    }
    const userId = parsed.userId;
    const reason = parsed.reason;
    try {
      const changed = await this.store.setPlatformOperatorGrant({
        userId,
        grant: parsed.grant,
        reason,
      });
      if (changed)
        this.logger.warn(
          {
            eventType: parsed.grant
              ? "account.platform_operator_granted"
              : "account.platform_operator_revoked",
            actor: { kind: "service", id: "account-access-cli" },
            realm: "platform",
            targetUserId: userId,
            reason,
          },
          "Platform operator grant changed",
        );
      return changed;
    } catch (error) {
      this.logger.error(
        {
          eventType: "account.platform_operator_grant_failed",
          actor: { kind: "service", id: "account-access-cli" },
          realm: "platform",
          targetUserId: userId,
          reason,
          err: normalizeError(error),
        },
        "Platform operator grant change failed",
      );
      throw error;
    }
  }
}

function validateOpaqueId(value: string): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 255 ||
    value.trim() !== value
  ) {
    throw new Error("InvalidAccountUserId");
  }
  return value;
}

function validateReason(value: string): string {
  if (typeof value !== "string" || !/^[a-z][a-z0-9_]{1,63}$/.test(value))
    throw new Error("InvalidAccountAccessReason");
  return value;
}
