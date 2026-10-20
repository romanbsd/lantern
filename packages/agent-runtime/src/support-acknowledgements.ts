import { ChatwootSupportActions } from "@lantern/adapters";
import {
  PostgresSupportAcknowledgementStore,
  SupportAcknowledgementRefusedError,
  PostgresSupportEventStore,
  type DatabaseClient,
} from "@lantern/db";
import { resolveSecret } from "@lantern/config";
import type { AuditRecorder, LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";

export class SupportAcknowledgementScheduler {
  private timer: NodeJS.Timeout | undefined;
  private active: Promise<void> | undefined;
  private stopping = false;
  private readonly store: PostgresSupportAcknowledgementStore;

  constructor(
    database: DatabaseClient,
    private readonly environment: NodeJS.ProcessEnv,
    private readonly options: {
      timeoutMs: number;
      allowedHosts: readonly string[];
    },
    private readonly audit: AuditRecorder,
    private readonly logger: LanternLogger,
  ) {
    this.store = new PostgresSupportAcknowledgementStore(database.sql);
    this.endpoints = new PostgresSupportEventStore(database.sql);
  }

  private readonly endpoints: PostgresSupportEventStore;

  async start(): Promise<void> {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => {
      void this.tick().catch((error: unknown) => {
        this.logger.error(
          {
            err: normalizeError(error),
            eventType: "support.acknowledgement.poll_failed",
          },
          "Website acknowledgement polling failed",
        );
      });
    }, 30_000);
    this.timer.unref();
    try {
      await this.tick();
    } catch (error) {
      clearInterval(this.timer);
      this.timer = undefined;
      throw error;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.active;
  }

  async tick(): Promise<void> {
    if (this.stopping || this.active) return;
    const work = this.processCandidates();
    this.active = work;
    try {
      await work;
    } finally {
      if (this.active === work) this.active = undefined;
    }
  }

  private async processCandidates(): Promise<void> {
    const candidates = await this.store.listCandidates(10);
    for (const candidate of candidates) {
      if (this.stopping) return;
      try {
        const authorization = await this.store.authorizeProviderRead(candidate);
        if (!authorization) continue;
        const endpointRows = await this.endpoints.listEndpoints(
          candidate.applicationId,
          candidate.connectionId,
        );
        const endpoint = endpointRows.find(
          (row) => row.id === candidate.endpointId,
        );
        if (!endpoint) continue;
        const client = new ChatwootSupportActions(
          candidate.accountIdentity,
          resolveSecret(this.environment, {
            name: authorization.secretRef,
            maxBytes: 8_192,
          }).reveal(),
          this.options.allowedHosts,
          this.options.timeoutMs,
          candidate.inboxId,
          fetch,
          this.logger,
        );
        const context = await client.readWebsiteAcknowledgementContext(
          candidate.conversationId,
        );
        const grant = await this.store.grant(candidate, context);
        if (grant && !grant.replayed && grant.action.status === "approved") {
          await this.audit({
            eventType: "support.acknowledgement.policy_approved",
            level: "info",
            applicationId: candidate.applicationId,
            companyId: authorization.companyId,
            actor: { kind: "service", id: "support-acknowledgement-policy" },
            source: "chatwoot_webhook",
            message:
              "Eligible website-chat acknowledgement received policy approval",
            metadata: {
              actionId: grant.action.id,
              endpointId: candidate.endpointId,
              receiptId: candidate.receiptId,
              evidenceId: candidate.evidenceId,
            },
          });
        }
      } catch (error) {
        const reason =
          error instanceof SupportAcknowledgementRefusedError
            ? error.reason
            : "candidate_processing_failed";
        await this.audit({
          eventType: "support.acknowledgement.policy_refused",
          level: "warn",
          applicationId: candidate.applicationId,
          actor: { kind: "service", id: "support-acknowledgement-policy" },
          source: "chatwoot_webhook",
          message: "Website-chat acknowledgement was refused by current policy",
          metadata: {
            reason,
            endpointId: candidate.endpointId,
            receiptId: candidate.receiptId,
            evidenceId: candidate.evidenceId,
            ...(error instanceof SupportAcknowledgementRefusedError
              ? {}
              : { err: normalizeError(error) }),
          },
        });
        if (!(error instanceof SupportAcknowledgementRefusedError)) {
          this.logger.error(
            {
              err: normalizeError(error),
              eventType: "support.acknowledgement.candidate_failed",
              applicationId: candidate.applicationId,
              endpointId: candidate.endpointId,
              receiptId: candidate.receiptId,
            },
            "Website acknowledgement candidate processing failed",
          );
        }
      }
    }
  }
}
