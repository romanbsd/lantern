import type { Run } from "@lantern/company-model";
import type { Sql } from "postgres";

export type AgentTaskState =
  | "created"
  | "retry"
  | "active"
  | "completed"
  | "cancelled"
  | "failed"
  | "unknown";

export type AgentJob = {
  jobId: string;
  runId: string;
  retryCount: number;
  retryLimit: number;
  createdAt?: string;
};

export type AgentJobHandler = (job: AgentJob) => Promise<void>;

export interface AgentTransport {
  start(): Promise<void>;
  stop(): Promise<void>;
  enqueue(transaction: Sql, run: Run): Promise<string>;
  work(handler: AgentJobHandler): Promise<void>;
  cancel(jobId: string): Promise<void>;
  recover(jobId: string): Promise<AgentTaskState>;
  health(): Promise<{ ready: boolean; queueDepth: number }>;
}
