import { PgBoss, type Db, type Job } from "pg-boss";
import type { Run } from "@lantern/company-model";
import type { Sql } from "postgres";
import {
  addTelemetryCounter,
  normalizeError,
  recordTelemetryHistogram,
  sanitizeForLogging,
  type LanternLogger,
} from "@lantern/observability";
import type {
  AgentJobHandler,
  AgentTaskState,
  AgentTransport,
} from "./transport.js";

export const AgentRunQueue = "lantern-agent-runs";
export const AgentRunDeadLetterQueue = "lantern-agent-runs-dead-letter";

type JobPayload = { runId: string };

export class PgBossAgentTransport implements AgentTransport {
  private workerId: string | null = null;

  constructor(
    private readonly boss: PgBoss,
    private readonly logger: LanternLogger,
    private readonly expireInSeconds?: number,
  ) {
    this.boss.on("error", (error) => {
      addTelemetryCounter("lantern_queue_internal_errors_total");
      this.logger.error(
        { err: normalizeError(error), eventType: "queue.internal_error" },
        "pg-boss internal error",
      );
    });
    this.boss.on("warning", (warning) => {
      addTelemetryCounter("lantern_queue_warnings_total");
      this.logger.warn(
        {
          eventType: "queue.warning",
          warning: sanitizeForLogging(warning),
        },
        "pg-boss warning",
      );
    });
    this.boss.on("wip", (workers) => {
      this.logger.debug(
        {
          eventType: "queue.work_in_progress",
          workers: sanitizeForLogging(workers),
        },
        "pg-boss worker state changed",
      );
    });
  }

  static fromConnectionString(
    connectionString: string,
    logger: LanternLogger,
    options: {
      migrate?: boolean;
      supervise?: boolean;
      expireInSeconds?: number;
      superviseIntervalSeconds?: number;
      pollingIntervalSeconds?: number;
    } = {},
  ): PgBossAgentTransport {
    return new PgBossAgentTransport(
      new PgBoss({
        connectionString,
        application_name: "lantern-agent-runtime",
        migrate: options.migrate ?? true,
        supervise: options.supervise ?? true,
        ...(options.superviseIntervalSeconds !== undefined
          ? { superviseIntervalSeconds: options.superviseIntervalSeconds }
          : {}),
        ...(options.pollingIntervalSeconds !== undefined
          ? { pollingIntervalSeconds: options.pollingIntervalSeconds }
          : {}),
        monitorIntervalSeconds: 60,
        // Diagnostic partitions need daily DDL. Non-migrating runtime identities
        // intentionally have no CREATE; logs/metrics/audit remain the diagnostics.
        persistWarnings: options.migrate ?? true,
        warningRetentionDays: 30,
        persistQueueStats: options.migrate ?? true,
        queueStatRetentionDays: 30,
        warningQueueSize: 1_000,
      }),
      logger,
      options.expireInSeconds,
    );
  }

  async start(): Promise<void> {
    this.logger.info({ eventType: "queue.starting" }, "Starting pg-boss");
    await this.boss.start();
    await this.boss.createQueue(AgentRunDeadLetterQueue, {
      policy: "standard",
      retentionSeconds: 30 * 24 * 60 * 60,
    });
    await this.boss.createQueue(AgentRunQueue, {
      policy: "standard",
      retryLimit: 3,
      ...(this.expireInSeconds !== undefined
        ? { expireInSeconds: this.expireInSeconds }
        : {}),
      retryDelay: 5,
      retryBackoff: true,
      deadLetter: AgentRunDeadLetterQueue,
      retentionSeconds: 14 * 24 * 60 * 60,
    });
    this.logger.info(
      { eventType: "queue.started", queue: AgentRunQueue },
      "pg-boss started",
    );
  }

  async stop(): Promise<void> {
    this.logger.info({ eventType: "queue.stopping" }, "Stopping pg-boss");
    if (this.workerId) {
      await this.boss.offWork(AgentRunQueue, { id: this.workerId });
      this.workerId = null;
    }
    await this.boss.stop({ graceful: true, timeout: 30_000 });
    this.logger.info({ eventType: "queue.stopped" }, "pg-boss stopped");
  }

  async enqueue(transaction: Sql, run: Run): Promise<string> {
    const jobId = await this.boss.send(
      AgentRunQueue,
      { runId: run.id },
      {
        id: run.id,
        retryLimit: 3,
        retryDelay: 5,
        retryBackoff: true,
        deadLetter: AgentRunDeadLetterQueue,
        db: postgresJsTransaction(transaction),
      },
    );
    if (!jobId) {
      throw new Error(`pg-boss refused duplicate run job ${run.id}`);
    }
    this.logger.info(
      { eventType: "queue.job.enqueued", jobId, runId: run.id },
      "Agent run job enqueued",
    );
    return jobId;
  }

  async work(handler: AgentJobHandler): Promise<void> {
    if (this.workerId)
      throw new Error("Agent transport worker already started");
    this.workerId = await this.boss.work<JobPayload>(
      AgentRunQueue,
      { batchSize: 1 },
      async (jobs: Job<JobPayload>[]) => {
        for (const job of jobs) {
          this.logger.info(
            {
              eventType: "queue.job.received",
              jobId: job.id,
              runId: job.data.runId,
            },
            "Agent run job received",
          );
          const metadata = (
            await this.boss.findJobs<JobPayload>(AgentRunQueue, { id: job.id })
          )[0];
          if (metadata?.createdOn) {
            recordTelemetryHistogram(
              "lantern_queue_age_milliseconds",
              Math.max(0, Date.now() - metadata.createdOn.getTime()),
              { queue: AgentRunQueue },
            );
          }
          await handler({
            jobId: job.id,
            runId: job.data.runId,
            retryCount: metadata?.retryCount ?? 0,
            retryLimit: metadata?.retryLimit ?? 0,
            ...(metadata?.createdOn
              ? { createdAt: metadata.createdOn.toISOString() }
              : {}),
          });
        }
      },
    );
  }

  async cancel(jobId: string): Promise<void> {
    await this.boss.cancel(AgentRunQueue, jobId);
    this.logger.info(
      { eventType: "queue.job.cancelled", jobId },
      "Agent run job cancelled",
    );
  }

  async recover(jobId: string): Promise<AgentTaskState> {
    const job = (
      await this.boss.findJobs<JobPayload>(AgentRunQueue, { id: jobId })
    )[0];
    return job?.state ?? "unknown";
  }

  async replayDeadLetter(transaction: Sql, jobId: string): Promise<boolean> {
    // The caller holds the scoped agent_run lock and enforces read-only recovery.
    // Non-retryable handlers may complete their envelope behind a dead-letter run.
    const db = postgresJsTransaction(transaction);
    const [job] = await this.boss.findJobs<JobPayload>(AgentRunQueue, {
      id: jobId,
      db,
    });
    const payload: unknown = job?.data;
    if (
      !job ||
      !payload ||
      typeof payload !== "object" ||
      !("runId" in payload) ||
      payload.runId !== jobId ||
      !["failed", "completed"].includes(job.state)
    ) {
      this.logger.warn(
        {
          eventType: "queue.dead_letter.replay_refused",
          jobId,
          errorCode: "envelope_not_replayable",
        },
        "Agent run queue envelope is not replayable",
      );
      return false;
    }
    let replayed: boolean;
    if (job.state === "failed") {
      // pg-boss 12.38's declaration omits CommandResponse fields; validate the
      // actual affected count rather than trusting command success alone.
      const response = (await this.boss.retry(AgentRunQueue, jobId, {
        db,
      })) as { affected?: number };
      replayed = response.affected === 1;
    } else {
      const removed = (await this.boss.deleteJob(AgentRunQueue, jobId, {
        db,
      })) as { affected?: number };
      if (removed.affected !== 1) return false;
      // A refused send rolls back deletion: both use the caller's transaction.
      const replacement = await this.boss.send(
        AgentRunQueue,
        { runId: jobId },
        {
          id: jobId,
          retryLimit: 3,
          retryDelay: 5,
          retryBackoff: true,
          deadLetter: AgentRunDeadLetterQueue,
          db,
        },
      );
      if (replacement !== jobId)
        throw new Error("pg-boss refused the replacement recovery envelope");
      replayed = true;
    }
    this.logger.info(
      { eventType: "queue.dead_letter.replayed", jobId, replayed },
      replayed
        ? "Agent run dead letter replayed"
        : "Agent run dead letter was not replayable",
    );
    return replayed;
  }

  async health(): Promise<{ ready: boolean; queueDepth: number }> {
    const [installed, queueDepth, deadLetters] = await Promise.all([
      this.boss.isInstalled(),
      this.boss.getQueue(AgentRunQueue),
      this.boss.getQueue(AgentRunDeadLetterQueue),
    ]);
    recordTelemetryHistogram(
      "lantern_queue_depth",
      queueDepth?.readyCount ?? 0,
      { queue: AgentRunQueue },
    );
    recordTelemetryHistogram(
      "lantern_queue_dead_letters",
      deadLetters?.readyCount ?? 0,
      { queue: AgentRunDeadLetterQueue },
    );
    return {
      ready: installed,
      queueDepth: queueDepth?.readyCount ?? 0,
    };
  }
}

function postgresJsTransaction(transaction: Sql): Db {
  return {
    executeSql: async (text, values) => {
      const rows = await transaction.unsafe(text, values as never[]);
      return { rows: [...rows] };
    },
  };
}
