import { randomUUID } from "node:crypto";
import type { CompanyEvent, PostgresCompanyEventStore } from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";

export type CompanyEventHandler = (event: CompanyEvent) => Promise<void>;

export class CompanyEventProjector {
  private readonly handlers = new Map<string, CompanyEventHandler[]>();
  private readonly workerId = `company-event-projector:${randomUUID()}`;
  private timer: NodeJS.Timeout | undefined;
  private draining = false;

  constructor(
    private readonly store: Pick<
      PostgresCompanyEventStore,
      "claimPending" | "acknowledge" | "reject"
    >,
    private readonly logger: LanternLogger,
    private readonly options: {
      pollIntervalMs: number;
      leaseDurationMs: number;
      batchSize: number;
      maxAttempts: number;
    },
  ) {}

  register(eventType: string, handler: CompanyEventHandler): void {
    const handlers = this.handlers.get(eventType) ?? [];
    handlers.push(handler);
    this.handlers.set(eventType, handlers);
  }

  start(): void {
    this.timer = setInterval(
      () =>
        void this.drain().catch((error: unknown) => {
          this.logger.error(
            {
              err: normalizeError(error),
              eventType: "company_event.projector_failed",
            },
            "Company-event projector failed",
          );
        }),
      this.options.pollIntervalMs,
    );
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async drain(): Promise<number> {
    if (this.draining || this.handlers.size === 0) return 0;
    this.draining = true;
    try {
      const events = await this.store.claimPending(
        this.workerId,
        [...this.handlers.keys()],
        this.options.batchSize,
        this.options.leaseDurationMs,
      );
      for (const event of events) {
        const handlers = this.handlers.get(event.eventType);
        if (!handlers) continue;
        try {
          for (const handler of handlers) await handler(event);
          await this.store.acknowledge(event.id, this.workerId);
        } catch (error) {
          await this.store.reject(
            event.id,
            this.workerId,
            error instanceof Error
              ? error.message
              : "Unknown projector failure",
            this.options.maxAttempts,
            retryDelayMs(event.publishAttemptCount + 1),
          );
          this.logger.error(
            {
              err: normalizeError(error),
              eventType: "company_event.handler_failed",
              companyEventId: event.id,
              companyEventType: event.eventType,
            },
            "Company-event handler failed",
          );
        }
      }
      return events.length;
    } finally {
      this.draining = false;
    }
  }
}

function retryDelayMs(attempt: number): number {
  return Math.min(300_000, 1_000 * 2 ** Math.max(attempt - 1, 0));
}
