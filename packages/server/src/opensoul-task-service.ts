import {
  CompanySchemaId,
  companySchemaDocument,
  type Run,
} from "@lantern/company-model";
import { schemaHash } from "@lantern/agent-runtime";
import {
  OpenSoulTaskNotFoundError,
  type OpenSoulTaskCommand,
  type OpenSoulTaskRecord,
  type OpenSoulTaskStore,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import type { RunControl } from "./routes/runs.js";

export type OpenSoulTaskSnapshot = {
  task: OpenSoulTaskRecord;
  run: Run;
  progress: Awaited<ReturnType<OpenSoulTaskStore["listProgress"]>>;
  evidence: Awaited<ReturnType<OpenSoulTaskStore["listEvidence"]>>;
  accounting: Awaited<ReturnType<OpenSoulTaskStore["getAccounting"]>>;
  approvalAuthority: "payload";
};

export class OpenSoulTaskService {
  constructor(
    private readonly store: OpenSoulTaskStore,
    private readonly runs: RunControl,
    private readonly logger: LanternLogger,
  ) {}

  async submit(
    command: OpenSoulTaskCommand,
    requestSha256: string,
  ): Promise<OpenSoulTaskSnapshot> {
    const task = await this.store.prepareTask(command, requestSha256);
    const attached = await this.ensureRun(task);
    this.logger.info(
      {
        eventType: "opensoul.task.queued",
        companyId: attached.companyId,
        applicationId: attached.applicationId,
        runId: attached.runId,
        openSoulTaskId: attached.openSoulTaskId,
      },
      "OpenSoul task is attached to a durable Lantern run",
    );
    return this.snapshotFor(attached);
  }

  async get(
    companyId: string,
    openSoulTaskId: string,
  ): Promise<OpenSoulTaskSnapshot> {
    const task = await this.requireTask(companyId, openSoulTaskId);
    return this.snapshotFor(await this.ensureRun(task));
  }

  async cancel(
    companyId: string,
    openSoulTaskId: string,
    serviceId: string,
  ): Promise<OpenSoulTaskSnapshot> {
    const task = await this.ensureRun(
      await this.requireTask(companyId, openSoulTaskId),
    );
    if (!task.runId)
      throw new Error("OpenSoul task recovery did not attach a run");
    await this.runs.cancel(
      task.applicationId,
      task.runId,
      `opensoul:${serviceId}`,
    );
    this.logger.info(
      {
        eventType: "opensoul.task.cancelled",
        companyId,
        applicationId: task.applicationId,
        runId: task.runId,
        openSoulTaskId,
      },
      "OpenSoul requested Lantern run cancellation",
    );
    return this.snapshotFor(task);
  }

  async recoverPending(): Promise<number> {
    const pending = await this.store.listPending();
    for (const task of pending) {
      try {
        await this.ensureRun(task);
      } catch (error) {
        this.logger.error(
          {
            err: normalizeError(error),
            eventType: "opensoul.task.recovery_failed",
            companyId: task.companyId,
            applicationId: task.applicationId,
            openSoulTaskId: task.openSoulTaskId,
          },
          "Failed to recover pending OpenSoul task",
        );
        throw error;
      }
    }
    if (pending.length > 0) {
      this.logger.info(
        { eventType: "opensoul.task.recovered", count: pending.length },
        "Recovered pending OpenSoul tasks",
      );
    }
    return pending.length;
  }

  private async ensureRun(
    task: OpenSoulTaskRecord,
  ): Promise<OpenSoulTaskRecord> {
    if (task.runId) return task;
    const existing = await this.store.findRunId(task.command);
    if (existing) {
      return this.store.attachRun(
        task.companyId,
        task.openSoulTaskId,
        existing,
      );
    }
    try {
      const run = await this.runs.create({
        companyId: task.companyId,
        applicationId: task.applicationId,
        role: task.command.role,
        capability: task.command.capability,
        input: task.command.input,
        requestedBy: {
          kind: "service",
          id: `opensoul:${task.command.openSoulAgentId}`,
        },
        recipient: task.command.recipient,
        idempotencyKey: task.command.idempotencyKey,
        schemaRef: CompanySchemaId,
        schemaHash: schemaHash(companySchemaDocument()),
        deadline: task.command.deadline,
      });
      return await this.store.attachRun(
        task.companyId,
        task.openSoulTaskId,
        run.id,
      );
    } catch (error) {
      // A concurrent request or restart recovery may have won the unique run
      // idempotency key. Re-read before surfacing the original failure.
      const recovered = await this.store.findRunId(task.command);
      if (recovered) {
        return this.store.attachRun(
          task.companyId,
          task.openSoulTaskId,
          recovered,
        );
      }
      throw error;
    }
  }

  private async requireTask(
    companyId: string,
    openSoulTaskId: string,
  ): Promise<OpenSoulTaskRecord> {
    const task = await this.store.getTask(companyId, openSoulTaskId);
    if (!task) {
      throw new OpenSoulTaskNotFoundError(
        `OpenSoul task not found: ${openSoulTaskId}`,
      );
    }
    return task;
  }

  private async snapshotFor(
    task: OpenSoulTaskRecord,
  ): Promise<OpenSoulTaskSnapshot> {
    if (!task.runId) throw new Error("OpenSoul task has no Lantern run");
    const run = await this.runs.get(task.applicationId, task.runId);
    if (!run) throw new Error(`Attached Lantern run is missing: ${task.runId}`);
    const [progress, evidence, accounting] = await Promise.all([
      this.store.listProgress(task.runId),
      this.store.listEvidence(task.applicationId, task.runId),
      this.store.getAccounting(task.applicationId, task.runId),
    ]);
    return {
      task,
      run,
      progress,
      evidence,
      accounting,
      approvalAuthority: "payload",
    };
  }
}
