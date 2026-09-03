import { z } from "zod";
import { lanternLogLevels, type LanternLogLevel } from "@lantern/observability";

const PositiveBigIntSchema = z
  .string()
  .regex(/^\d+$/, "must be a positive integer")
  .transform(BigInt)
  .refine((value) => value > 0n, "must be a positive integer");

const EnvironmentSchema = z
  .object({
    DATABASE_URL: z.url(),
    LANTERN_OPENAI_MODEL: z.string().trim().min(1).default("gpt-5-mini"),
    LANTERN_OPENAI_LARGE_MODEL: z.string().trim().min(1).default("gpt-5.5"),
    LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS: PositiveBigIntSchema,
    LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS: PositiveBigIntSchema,
    LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS: PositiveBigIntSchema,
    LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS: PositiveBigIntSchema,
    LANTERN_OPENAI_MAX_OUTPUT_TOKENS: z.coerce
      .number()
      .int()
      .min(1)
      .max(100_000)
      .default(4_000),
    LANTERN_LOG_LEVEL: z.enum(lanternLogLevels).default("info"),
    LANTERN_AUDIT_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(3650)
      .default(180),
    LANTERN_WORKER_HEALTH_HOST: z.string().trim().min(1).default("0.0.0.0"),
    LANTERN_WORKER_HEALTH_PORT: z.coerce
      .number()
      .int()
      .min(1)
      .max(65_535)
      .default(3212),
    LANTERN_EXTERNAL_ACTION_POLL_MS: z.coerce
      .number()
      .int()
      .min(250)
      .max(60_000)
      .default(2_000),
    LANTERN_EXTERNAL_ACTION_LEASE_MS: z.coerce
      .number()
      .int()
      .min(5_000)
      .max(3_600_000)
      .default(60_000),
    LANTERN_EXTERNAL_ACTION_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(900_000)
      .default(30_000),
    LANTERN_EXTERNAL_ACTION_MAX_ATTEMPTS: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .default(5),
    LANTERN_PAGESPEED_API_KEY: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    ),
    LANTERN_PAGESPEED_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_MEMORY_PROJECTOR_POLL_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60_000)
      .default(1_000),
    LANTERN_MEMORY_PROJECTOR_LEASE_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(3_600_000)
      .default(60_000),
    LANTERN_MEMORY_PROJECTOR_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(25),
    LANTERN_MEMORY_PROJECTOR_MAX_ATTEMPTS: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .default(5),
  })
  .loose();

export type WorkerConfig = {
  databaseUrl: string;
  defaultModel: string;
  largeModel: string;
  inputPrice: bigint;
  outputPrice: bigint;
  largeInputPrice: bigint;
  largeOutputPrice: bigint;
  maxOutputTokens: number;
  logLevel: LanternLogLevel;
  auditRetentionDays: number;
  healthHost: string;
  healthPort: number;
  externalActionPollMs: number;
  externalActionLeaseMs: number;
  externalActionTimeoutMs: number;
  externalActionMaxAttempts: number;
  pageSpeedApiKey?: string;
  pageSpeedTimeoutMs: number;
  memoryProjectorPollMs: number;
  memoryProjectorLeaseMs: number;
  memoryProjectorBatchSize: number;
  memoryProjectorMaxAttempts: number;
};

export function loadWorkerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): WorkerConfig {
  const value = EnvironmentSchema.parse(environment);
  return {
    databaseUrl: value.DATABASE_URL,
    defaultModel: value.LANTERN_OPENAI_MODEL,
    largeModel: value.LANTERN_OPENAI_LARGE_MODEL,
    inputPrice: value.LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS,
    outputPrice: value.LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS,
    largeInputPrice: value.LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS,
    largeOutputPrice:
      value.LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS,
    maxOutputTokens: value.LANTERN_OPENAI_MAX_OUTPUT_TOKENS,
    logLevel: value.LANTERN_LOG_LEVEL,
    auditRetentionDays: value.LANTERN_AUDIT_RETENTION_DAYS,
    healthHost: value.LANTERN_WORKER_HEALTH_HOST,
    healthPort: value.LANTERN_WORKER_HEALTH_PORT,
    externalActionPollMs: value.LANTERN_EXTERNAL_ACTION_POLL_MS,
    externalActionLeaseMs: value.LANTERN_EXTERNAL_ACTION_LEASE_MS,
    externalActionTimeoutMs: value.LANTERN_EXTERNAL_ACTION_TIMEOUT_MS,
    externalActionMaxAttempts: value.LANTERN_EXTERNAL_ACTION_MAX_ATTEMPTS,
    ...(value.LANTERN_PAGESPEED_API_KEY
      ? { pageSpeedApiKey: value.LANTERN_PAGESPEED_API_KEY }
      : {}),
    pageSpeedTimeoutMs: value.LANTERN_PAGESPEED_TIMEOUT_MS,
    memoryProjectorPollMs: value.LANTERN_MEMORY_PROJECTOR_POLL_MS,
    memoryProjectorLeaseMs: value.LANTERN_MEMORY_PROJECTOR_LEASE_MS,
    memoryProjectorBatchSize: value.LANTERN_MEMORY_PROJECTOR_BATCH_SIZE,
    memoryProjectorMaxAttempts: value.LANTERN_MEMORY_PROJECTOR_MAX_ATTEMPTS,
  };
}
