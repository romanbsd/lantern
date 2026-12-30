/* eslint-disable @typescript-eslint/unbound-method */
import { describe, expect, it, vi } from "vitest";
import type { MemoryRecord } from "@lantern/company-model";
import { createLogger } from "@lantern/observability";
import {
  MemoryOutboxProjector,
  type DerivedMemoryBackend,
  type MemoryOutboxProjectionStore,
  type MemoryOutboxTask,
} from "../src/index.js";

describe("MemoryOutboxProjector", () => {
  it("starts and stops its polling timer", () => {
    vi.useFakeTimers();
    const { backend, store } = harness(outboxTask("retain"), []);
    const projector = createProjector(store, backend);

    try {
      projector.start();
      projector.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("indexes retained memory and acknowledges only after the backend succeeds", async () => {
    const task = outboxTask("retain");
    const record = memoryRecord();
    const { backend, store } = harness(task, [record]);
    const projector = createProjector(store, backend);

    await expect(projector.drain()).resolves.toBe(1);

    expect(backend.index).toHaveBeenCalledWith(record);
    expect(store.acknowledge).toHaveBeenCalledOnce();
    expect(store.reject).not.toHaveBeenCalled();
  });

  it("resolves a prior retry alert after projection succeeds", async () => {
    const task = outboxTask("retain");
    const { backend, store } = harness(task, [memoryRecord()]);
    const alerts = {
      raise: vi.fn(async () => undefined),
      resolve: vi.fn(async () => true),
    };

    await createProjector(store, backend, alerts).drain();

    expect(alerts.resolve).toHaveBeenCalledWith("memory-projection:1:failed");
  });

  it("removes invalidated memory in its canonical namespace", async () => {
    const task = outboxTask("invalidate");
    const record = memoryRecord();
    const { backend, store } = harness(task, [record]);
    const projector = createProjector(store, backend);

    await projector.drain();

    expect(backend.remove).toHaveBeenCalledWith(record);
    expect(store.records).toHaveBeenCalledWith(task);
  });

  it("removes the previous record before projecting a superseding record", async () => {
    const previous = memoryRecord();
    const replacement = {
      ...memoryRecord(),
      id: "77777777-7777-4777-8777-777777777777",
      supersedesId: previous.id,
    };
    const task = {
      ...outboxTask("supersede"),
      memoryId: replacement.id,
      payload: { previousId: previous.id },
    };
    const { backend, store } = harness(task, [replacement]);
    vi.mocked(store.records).mockImplementation(async (requested) =>
      requested.memoryId === previous.id ? [previous] : [replacement],
    );

    await createProjector(store, backend).drain();

    expect(backend.remove).toHaveBeenCalledWith(previous);
    expect(backend.index).toHaveBeenCalledWith(replacement);
  });

  it("retains failed work for retry instead of acknowledging it", async () => {
    const task = outboxTask("retain");
    const { backend, store } = harness(task, [memoryRecord()]);
    vi.mocked(backend.index).mockRejectedValueOnce(
      new Error("backend offline"),
    );
    const projector = createProjector(store, backend);

    await projector.drain();

    expect(store.reject).toHaveBeenCalledWith(
      task.id,
      expect.stringMatching(/^memory-projector:/),
      "backend offline",
      3,
      1_000,
    );
    expect(store.acknowledge).not.toHaveBeenCalled();
  });

  it("deduplicates a dead-letter alert by outbox task fingerprint", async () => {
    const task = { ...outboxTask("retain"), attemptCount: 2 };
    const { backend, store } = harness(task, [memoryRecord()]);
    vi.mocked(backend.index).mockRejectedValueOnce(
      new Error("backend offline"),
    );
    const alerts = { raise: vi.fn(async () => undefined) };

    await createProjector(store, backend, alerts).drain();

    expect(alerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({
        fingerprint: "memory-projection:1:failed",
        kind: "memory_projection.dead_lettered",
        severity: "critical",
      }),
    );
  });

  it("replaces a derived scope from canonical records in a rebuild task", async () => {
    const task = {
      ...outboxTask("rebuild"),
      memoryId: null,
      payload: {
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        applicationId: "11111111-1111-4111-8111-111111111111",
      },
    };
    const records = [
      memoryRecord(),
      { ...memoryRecord(), id: "88888888-8888-4888-8888-888888888888" },
    ];
    const { backend, store } = harness(task, records);

    await createProjector(store, backend).drain();

    expect(backend.replace).toHaveBeenCalledWith(
      {
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        applicationId: "11111111-1111-4111-8111-111111111111",
      },
      records,
    );
    expect(backend.index).not.toHaveBeenCalled();
    expect(store.acknowledge).toHaveBeenCalledOnce();
  });

  it("rejects malformed invalidation and missing projection records", async () => {
    const invalidation = { ...outboxTask("invalidate"), memoryId: null };
    const first = harness(invalidation, []);
    await createProjector(first.store, first.backend).drain();
    expect(first.store.reject).toHaveBeenCalledWith(
      invalidation.id,
      expect.any(String),
      "Invalidate task has no memory ID",
      3,
      1_000,
    );

    const retain = outboxTask("retain");
    const second = harness(retain, []);
    await createProjector(second.store, second.backend).drain();
    expect(second.store.reject).toHaveBeenCalledWith(
      retain.id,
      expect.any(String),
      "Memory projection record was not found",
      3,
      1_000,
    );
  });
});

function harness(task: MemoryOutboxTask, records: readonly MemoryRecord[]) {
  const store: MemoryOutboxProjectionStore = {
    claim: vi.fn(async () => [task]),
    records: vi.fn(async () => records),
    acknowledge: vi.fn(async () => undefined),
    reject: vi.fn(async () => undefined),
  };
  const backend: DerivedMemoryBackend = {
    name: "test-derived",
    index: vi.fn(async (record: MemoryRecord): Promise<string> => record.id),
    remove: vi.fn(async () => undefined),
    replace: vi.fn(async () => undefined),
    recall: vi.fn(async () => []),
    link: vi.fn(async () => undefined),
    reflect: vi.fn(async () => ""),
    inspect: vi.fn(async () => ({ ids: [], indexSize: 0 })),
    health: vi.fn(async () => ({ ready: true })),
    close: vi.fn(async () => undefined),
  };
  return { backend, store };
}

function createProjector(
  store: MemoryOutboxProjectionStore,
  backend: DerivedMemoryBackend,
  alerts?: {
    raise(input: unknown): Promise<void>;
    resolve?(fingerprint: string): Promise<boolean>;
  },
) {
  return new MemoryOutboxProjector(
    store,
    backend,
    createLogger({ service: "test", level: "silent" }),
    {
      pollIntervalMs: 60_000,
      leaseDurationMs: 30_000,
      batchSize: 10,
      maxAttempts: 3,
    },
    alerts,
  );
}

function outboxTask(
  operation: MemoryOutboxTask["operation"],
): MemoryOutboxTask {
  return {
    id: 1,
    memoryId: "99999999-9999-4999-8999-999999999999",
    operation,
    payload: {},
    attemptCount: 0,
  };
}

function memoryRecord(): MemoryRecord {
  return {
    id: "99999999-9999-4999-8999-999999999999",
    type: "memory_record",
    schemaVersion: "1.0.0",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId: "11111111-1111-4111-8111-111111111111",
    createdAt: "2026-09-02T12:00:00Z",
    createdBy: { kind: "agent", id: "analyst" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    memoryClass: "semantic",
    scope: "application",
    scopeId: "11111111-1111-4111-8111-111111111111",
    sensitivity: "internal",
    content: "Evidence-backed finding",
    confidence: 0.9,
    validFrom: "2026-09-02T12:00:00Z",
    validUntil: null,
    evidenceIds: [],
    supersedesId: null,
    invalidatedAt: null,
  };
}
