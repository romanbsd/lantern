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
  };
}
