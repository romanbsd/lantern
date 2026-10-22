import { WorkspaceSpendingControlInputSchema } from "@lantern/contracts";
import type { PostgresWorkspaceSpendingStore } from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import { z } from "zod";

/** Trusted operator service, deliberately not exposed as a customer endpoint. */
export class WorkspaceSpendingService {
  constructor(
    private readonly store: Pick<
      PostgresWorkspaceSpendingStore,
      "setControl" | "getStatus"
    >,
    private readonly logger: LanternLogger,
  ) {}

  async setControl(raw: unknown, actorId: string) {
    const actor = { kind: "service" as const, id: actorId };
    try {
      z.string()
        .regex(/^[a-z][a-z0-9_-]{1,63}$/)
        .parse(actorId);
      const input = WorkspaceSpendingControlInputSchema.parse(raw);
      return await this.store.setControl({ ...input, actor });
    } catch (error) {
      this.logger.error(
        {
          eventType: "workspace.spending_control_failed",
          actor,
          err: normalizeError(error),
        },
        "Workspace spending control failed",
      );
      throw error;
    }
  }

  async getStatus(companyId: string) {
    return this.store.getStatus(z.uuid().parse(companyId));
  }
}
