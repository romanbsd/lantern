import { PgBoss, type Db, type Job } from "pg-boss";
import type { Run } from "@lantern/company-model";
import type { Sql } from "postgres";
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

  constructor(private readonly boss: PgBoss) {}

  static fromConnectionString(connectionString: string): PgBossAgentTransport {
    return new PgBossAgentTransport(
      new PgBoss({
        connectionString,
        application_name: "lantern-agent-runtime",
        migrate: true,
        supervise: true,
      }),
    );
  }

  async start(): Promise<void> {
    await this.boss.start();
    await this.boss.createQueue(AgentRunDeadLetterQueue, {
      policy: "standard",
      retentionSeconds: 30 * 24 * 60 * 60,
    });
    await this.boss.createQueue(AgentRunQueue, {
      policy: "standard",
      retryLimit: 3,
      retryDelay: 5,
      retryBackoff: true,
      deadLetter: AgentRunDeadLetterQueue,
      retentionSeconds: 14 * 24 * 60 * 60,
    });
  }

  async stop(): Promise<void> {
    if (this.workerId) {
      await this.boss.offWork(AgentRunQueue, { id: this.workerId });
      this.workerId = null;
    }
    await this.boss.stop({ graceful: true, timeout: 30_000 });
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
          const metadata = (
            await this.boss.findJobs<JobPayload>(AgentRunQueue, { id: job.id })
          )[0];
          await handler({
            jobId: job.id,
            runId: job.data.runId,
            retryCount: metadata?.retryCount ?? 0,
            retryLimit: metadata?.retryLimit ?? 0,
          });
        }
      },
    );
  }

  async cancel(jobId: string): Promise<void> {
    await this.boss.cancel(AgentRunQueue, jobId);
  }

  async recover(jobId: string): Promise<AgentTaskState> {
    const job = (
      await this.boss.findJobs<JobPayload>(AgentRunQueue, { id: jobId })
    )[0];
    return job?.state ?? "unknown";
  }

  async health(): Promise<{ ready: boolean; queueDepth: number }> {
    const [installed, queueDepth] = await Promise.all([
      this.boss.isInstalled(),
      this.boss.getQueue(AgentRunQueue),
    ]);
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
