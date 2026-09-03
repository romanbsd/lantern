import type { MemoryRecord } from "@lantern/company-model";
import {
  HttpEmbeddingProvider,
  MnemonEmbeddingError,
  createMnemon,
  type EmbeddingProtocol,
  type EmbeddingProvider,
  type ManagedInsightInput,
  type Mnemon,
} from "@lantern/mnemon";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import { Pool } from "pg";
import type { DerivedMemoryBackend, MemoryRecallQuery } from "./types.js";

export type MnemonDerivedMemoryBackendOptions = {
  databaseUrl?: string;
  pool?: Pool;
  schema?: string;
  embeddingProvider?: EmbeddingProvider;
  embeddingFailureMode?: "fail" | "keyword";
  connectionTimeoutMs?: number;
  queryTimeoutMs?: number;
  logger: LanternLogger;
};

export type MnemonEnvironment = Record<string, string | undefined>;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** Namespace construction is deliberately closed over canonical domain UUIDs. */
export function mnemonNamespace(scope: {
  companyId: string;
  applicationId: string | null;
}): string {
  assertCanonicalUuid(scope.companyId, "companyId");
  if (scope.applicationId === null) return `company:${scope.companyId}`;
  assertCanonicalUuid(scope.applicationId, "applicationId");
  return `company:${scope.companyId}:application:${scope.applicationId}`;
}

export function mnemonBackendOptionsFromEnv(
  env: MnemonEnvironment,
  logger: LanternLogger,
): MnemonDerivedMemoryBackendOptions {
  const databaseUrl =
    nonEmpty(env.LANTERN_MNEMON_DATABASE_URL) ?? nonEmpty(env.DATABASE_URL);
  if (!databaseUrl) {
    throw new Error("LANTERN_MNEMON_DATABASE_URL or DATABASE_URL is required");
  }
  const protocol = optionalProtocol(
    env.LANTERN_MNEMON_EMBED_PROTOCOL ?? "llamacpp",
  );
  return {
    databaseUrl,
    schema: env.LANTERN_MNEMON_SCHEMA ?? "mnemon",
    ...(protocol
      ? {
          embeddingProvider: new HttpEmbeddingProvider({
            protocol,
            endpoint:
              nonEmpty(env.LANTERN_MNEMON_EMBED_ENDPOINT) ??
              "https://nomic-embed-text-ah1w.onrender.com",
            ...(env.LANTERN_MNEMON_EMBED_MODEL
              ? { model: env.LANTERN_MNEMON_EMBED_MODEL }
              : {}),
            ...optionalNumberProperty(
              "dimensions",
              env.LANTERN_MNEMON_EMBED_DIMENSIONS,
              "LANTERN_MNEMON_EMBED_DIMENSIONS",
            ),
            ...(env.LANTERN_MNEMON_EMBED_API_KEY
              ? { apiKey: env.LANTERN_MNEMON_EMBED_API_KEY }
              : {}),
            ...optionalNumberProperty(
              "timeoutMs",
              env.LANTERN_MNEMON_EMBED_TIMEOUT_MS,
              "LANTERN_MNEMON_EMBED_TIMEOUT_MS",
            ),
          }),
        }
      : {}),
    embeddingFailureMode: embeddingFailureMode(
      env.LANTERN_MNEMON_EMBED_FAILURE_MODE,
    ),
    connectionTimeoutMs:
      optionalPositiveInt(
        env.LANTERN_MNEMON_CONNECTION_TIMEOUT_MS,
        "LANTERN_MNEMON_CONNECTION_TIMEOUT_MS",
      ) ?? 5_000,
    queryTimeoutMs:
      optionalPositiveInt(
        env.LANTERN_MNEMON_QUERY_TIMEOUT_MS,
        "LANTERN_MNEMON_QUERY_TIMEOUT_MS",
      ) ?? 15_000,
    logger,
  };
}

export class MnemonDerivedMemoryBackend implements DerivedMemoryBackend {
  readonly name = "mnemon";
  private readonly pool: Pool;
  private readonly ownsPool: boolean;
  private readonly schema: string;
  private readonly clients = new Map<string, Promise<Mnemon>>();
  private initializationTail: Promise<void> = Promise.resolve();
  private degradedReason: string | undefined;

  constructor(private readonly options: MnemonDerivedMemoryBackendOptions) {
    if ((options.pool === undefined) === (options.databaseUrl === undefined)) {
      throw new Error("Exactly one of pool or databaseUrl is required");
    }
    this.ownsPool = options.pool === undefined;
    this.pool =
      options.pool ??
      new Pool({
        connectionString: options.databaseUrl,
        connectionTimeoutMillis: options.connectionTimeoutMs ?? 5_000,
        query_timeout: options.queryTimeoutMs ?? 15_000,
      });
    this.schema = options.schema ?? "mnemon";
  }

  async index(record: MemoryRecord): Promise<string> {
    const client = await this.clientFor(record, true);
    await this.withEmbeddingFallback(record, client, (mnemon) =>
      mnemon.upsert(toManagedInsight(record)),
    );
    return record.id;
  }

  async remove(record: MemoryRecord): Promise<void> {
    const client = await this.clientFor(record, false);
    await client.forget(record.id);
  }

  async recall(
    query: MemoryRecallQuery & { text: string },
  ): Promise<readonly string[]> {
    if (!query.text.trim()) throw new Error("A recall query is required");
    const scopes = [
      { companyId: query.companyId, applicationId: query.applicationId },
      ...(query.includeCompanyMemory === true
        ? [{ companyId: query.companyId, applicationId: null }]
        : []),
    ];
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const ranked: string[] = [];
    for (const scope of scopes) {
      const client = await this.clientFor(scope, true);
      const result = await this.withEmbeddingFallback(scope, client, (mnemon) =>
        mnemon.recall({ query: query.text, limit, source: "lantern-memory" }),
      );
      for (const hit of result.results) {
        if (!ranked.includes(hit.insight.id)) ranked.push(hit.insight.id);
        if (ranked.length === limit) return ranked;
      }
    }
    return ranked;
  }

  reflect(question: string, records: readonly MemoryRecord[]): Promise<string> {
    if (!question.trim()) throw new Error("A reflection question is required");
    return Promise.resolve(records.map((record) => record.content).join("\n"));
  }

  async health(): Promise<{
    ready: boolean;
    degraded?: boolean;
    reason?: string;
  }> {
    try {
      await this.pool.query("SELECT 1");
      return this.degradedReason
        ? { ready: true, degraded: true, reason: this.degradedReason }
        : { ready: true, degraded: false };
    } catch (error) {
      return { ready: false, reason: normalizeError(error).message };
    }
  }

  async inspect(scope: {
    companyId: string;
    applicationId: string | null;
  }): Promise<{ ids: readonly string[]; indexSize: number }> {
    const client = await this.clientFor(scope, false);
    const [insights, status] = await Promise.all([
      client.list({ source: "lantern-memory", limit: 10_000 }),
      client.status(),
    ]);
    return {
      ids: insights.map((insight) => insight.id),
      indexSize: status.insights,
    };
  }

  async close(): Promise<void> {
    const clients = await Promise.allSettled(this.clients.values());
    await Promise.all(
      clients.flatMap((result) =>
        result.status === "fulfilled" ? [result.value.close()] : [],
      ),
    );
    this.clients.clear();
    if (this.ownsPool) await this.pool.end();
  }

  private async clientFor(
    scope: { companyId: string; applicationId: string | null },
    useEmbedding: boolean,
  ): Promise<Mnemon> {
    const namespace = mnemonNamespace(scope);
    const cacheKey = `${namespace}:${useEmbedding ? "primary" : "keyword"}`;
    const existing = this.clients.get(cacheKey);
    if (existing) return existing;
    const client = createMnemon({
      namespace,
      pool: this.pool,
      schema: this.schema,
      ...(useEmbedding && this.options.embeddingProvider
        ? { embeddingProvider: this.options.embeddingProvider }
        : {}),
      defaults: { source: "lantern-memory" },
    });
    const initialized = this.queueInitialization(client);
    this.clients.set(cacheKey, initialized);
    initialized.catch(() => this.clients.delete(cacheKey));
    return initialized;
  }

  private queueInitialization(client: Mnemon): Promise<Mnemon> {
    const initialized = this.initializationTail.then(async () => {
      await client.initialize();
      return client;
    });
    this.initializationTail = initialized.then(
      () => undefined,
      () => undefined,
    );
    return initialized;
  }

  private async withEmbeddingFallback<T>(
    scope: { companyId: string; applicationId: string | null },
    primary: Mnemon,
    operation: (client: Mnemon) => Promise<T>,
  ): Promise<T> {
    try {
      const result = await operation(primary);
      this.degradedReason = undefined;
      return result;
    } catch (error) {
      if (
        !(error instanceof MnemonEmbeddingError) ||
        this.options.embeddingFailureMode === "fail"
      ) {
        throw error;
      }
      this.degradedReason = error.message;
      this.options.logger.warn(
        {
          err: normalizeError(error),
          eventType: "memory.mnemon_embedding_degraded",
          namespace: mnemonNamespace(scope),
        },
        "Mnemon fell back to keyword retrieval",
      );
      return operation(await this.clientFor(scope, false));
    }
  }
}

function toManagedInsight(record: MemoryRecord): ManagedInsightInput {
  return {
    id: record.id,
    content: record.content,
    category: categoryFor(record.memoryClass),
    importance: importanceFor(record.confidence),
    tags: [
      `class:${record.memoryClass}`,
      `sensitivity:${record.sensitivity}`,
      `scope:${record.scope}`,
    ],
    source: "lantern-memory",
    createdAt: record.createdAt,
    metadata: {
      memoryId: record.id,
      companyId: record.companyId,
      applicationId: record.applicationId,
      memoryClass: record.memoryClass,
      scope: record.scope,
      scopeId: record.scopeId,
      sensitivity: record.sensitivity,
      confidence: record.confidence,
      evidenceIds: record.evidenceIds,
      provenance: record.provenance,
      validFrom: record.validFrom,
      validUntil: record.validUntil,
      supersedesId: record.supersedesId,
      traceId: record.traceId,
      causationId: record.causationId,
      correlationId: record.correlationId,
    },
  };
}

function categoryFor(
  memoryClass: MemoryRecord["memoryClass"],
): "context" | "fact" | "insight" | "decision" {
  switch (memoryClass) {
    case "episodic":
      return "context";
    case "semantic":
      return "fact";
    case "procedural":
      return "insight";
    case "decision":
    case "directive":
      return "decision";
  }
}

function importanceFor(confidence: number): 1 | 2 | 3 | 4 | 5 {
  return Math.min(5, Math.max(1, Math.round(confidence * 4) + 1)) as
    1 | 2 | 3 | 4 | 5;
}

function assertCanonicalUuid(value: string, label: string): void {
  if (!UUID_RE.test(value)) {
    throw new Error(`${label} must be a canonical lowercase UUID`);
  }
}

function optionalProtocol(
  value: string | undefined,
): EmbeddingProtocol | undefined {
  if (value === undefined || value === "") return undefined;
  if (value === "llamacpp" || value === "openai" || value === "ollama") {
    return value;
  }
  throw new Error("LANTERN_MNEMON_EMBED_PROTOCOL is invalid");
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.length === 0 ? undefined : value;
}

function embeddingFailureMode(value: string | undefined): "fail" | "keyword" {
  if (value === undefined || value === "" || value === "keyword") {
    return "keyword";
  }
  if (value === "fail") return "fail";
  throw new Error("LANTERN_MNEMON_EMBED_FAILURE_MODE is invalid");
}

function optionalPositiveInt(
  value: string | undefined,
  label: string,
): number | undefined {
  if (value === undefined || value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return parsed;
}

function optionalNumberProperty<K extends string>(
  key: K,
  value: string | undefined,
  label: string,
): Partial<Record<K, number>> {
  const parsed = optionalPositiveInt(value, label);
  return parsed === undefined ? {} : ({ [key]: parsed } as Record<K, number>);
}
