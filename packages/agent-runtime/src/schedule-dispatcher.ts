import {
  CompanySchemaId,
  companySchemaDocument,
  type Run,
} from "@lantern/company-model";
import type { ClaimedScheduleOccurrence } from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import type { AgentRunCoordinator } from "./coordinator.js";
import { schemaHash } from "./coordinator.js";
import type { AgentRunStore } from "./store.js";

export interface ScheduleOccurrenceStore {
  claimDue(
    now: Date,
    owner: string,
    leaseDurationMs: number,
    limit: number,
  ): Promise<readonly ClaimedScheduleOccurrence[]>;
  markEnqueued(
    occurrence: ClaimedScheduleOccurrence,
    owner: string,
    runId: string,
    now?: Date,
  ): Promise<void>;
  releaseClaim(
    occurrence: ClaimedScheduleOccurrence,
    owner: string,
    error: string,
    now?: Date,
  ): Promise<void>;
}

export type ScheduleDispatcherOptions = {
  owner: string;
  pollIntervalMs: number;
  leaseDurationMs: number;
  batchSize: number;
};

export class ScheduleDispatcher {
  private timer: NodeJS.Timeout | undefined;
  private active: Promise<void> | undefined;
  private stopping = false;

  constructor(
    private readonly schedules: ScheduleOccurrenceStore,
    private readonly runs: AgentRunStore,
    private readonly coordinator: AgentRunCoordinator,
    private readonly logger: LanternLogger,
    private readonly options: ScheduleDispatcherOptions,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  start(): void {
    if (this.timer || this.active) return;
    this.stopping = false;
    this.scheduleNext(0);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.active;
  }

  async dispatchOnce(): Promise<number> {
    const now = this.clock();
    const occurrences = await this.schedules.claimDue(
      now,
      this.options.owner,
      this.options.leaseDurationMs,
      this.options.batchSize,
    );
    let enqueued = 0;
    for (const occurrence of occurrences) {
      try {
        const run = await this.findOrCreateRun(occurrence);
        await this.schedules.markEnqueued(
          occurrence,
          this.options.owner,
          run.id,
          this.clock(),
        );
        enqueued += 1;
        this.logger.info(
          {
            eventType: "schedule.run_enqueued",
            applicationId: occurrence.applicationId,
            runId: run.id,
            scheduleId: occurrence.scheduleId,
            scheduledAt: occurrence.scheduledAt,
          },
          "Scheduled run enqueued",
        );
      } catch (error) {
        const normalized = normalizeError(error);
        this.logger.error(
          {
            err: normalized,
            eventType: "schedule.dispatch_failed",
            applicationId: occurrence.applicationId,
            scheduleId: occurrence.scheduleId,
            scheduledAt: occurrence.scheduledAt,
          },
          "Scheduled run dispatch failed",
        );
        await this.schedules.releaseClaim(
          occurrence,
          this.options.owner,
          normalized.message,
          this.clock(),
        );
      }
    }
    return enqueued;
  }

  private scheduleNext(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.active = this.dispatchOnce()
        .then((count) => {
          if (count > 0) {
            this.logger.debug(
              { eventType: "schedule.poll_completed", enqueuedCount: count },
              "Schedule poll completed",
            );
          }
        })
        .catch((error: unknown) => {
          this.logger.error(
            { err: normalizeError(error), eventType: "schedule.poll_failed" },
            "Schedule poll failed",
          );
        })
        .finally(() => {
          this.active = undefined;
          if (!this.stopping) this.scheduleNext(this.options.pollIntervalMs);
        });
    }, delayMs);
    this.timer.unref();
  }

  private async findOrCreateRun(
    occurrence: ClaimedScheduleOccurrence,
  ): Promise<Run> {
    const template = occurrence.template;
    const existing = await this.runs.getByIdempotency(
      occurrence.applicationId,
      template.capability,
      occurrence.idempotencyKey,
    );
    if (existing) return assertSameScheduledRun(existing, occurrence);
    try {
      return await this.coordinator.create({
        companyId: occurrence.companyId,
        applicationId: occurrence.applicationId,
        role: template.role,
        capability: template.capability,
        input: template.input,
        recipient: template.recipient,
        idempotencyKey: occurrence.idempotencyKey,
        requestedBy: { kind: "service", id: "lantern-scheduler" },
        schemaRef: template.schemaRef || CompanySchemaId,
        schemaHash: template.schemaHash || schemaHash(companySchemaDocument()),
        parentRunId: null,
        deadline: null,
      });
    } catch (error) {
      const raced = await this.runs.getByIdempotency(
        occurrence.applicationId,
        template.capability,
        occurrence.idempotencyKey,
      );
      if (!raced) throw error;
      return assertSameScheduledRun(raced, occurrence);
    }
  }
}

function assertSameScheduledRun(
  run: Run,
  occurrence: ClaimedScheduleOccurrence,
): Run {
  const template = occurrence.template;
  if (
    run.companyId !== occurrence.companyId ||
    run.applicationId !== occurrence.applicationId ||
    run.role !== template.role ||
    run.capability !== template.capability ||
    JSON.stringify(run.input) !== JSON.stringify(template.input)
  ) {
    throw new Error(
      "Schedule idempotency key resolves to a different run request",
    );
  }
  return run;
}
