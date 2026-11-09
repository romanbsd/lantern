import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { googlePlayMcpAdapterRevision } from "@lantern/contracts";
import { z } from "zod";
import { lanternLogLevels, type LanternLogLevel } from "@lantern/observability";
import {
  MARKETING_EVE_FLEET_BASE_PORT,
  marketingRoleIds,
  type MarketingRoleId,
} from "./marketing-role-packs.js";

const defaultEveAgentHosts = Object.freeze(
  Object.fromEntries(
    marketingRoleIds.map((roleId, index) => [
      roleId,
      `http://127.0.0.1:${String(MARKETING_EVE_FLEET_BASE_PORT + index)}`,
    ]),
  ) as Record<MarketingRoleId, string>,
);

const PositiveBigIntSchema = z
  .string()
  .regex(/^\d+$/, "must be a positive integer")
  .transform(BigInt)
  .refine((value) => value > 0n, "must be a positive integer");

function hasNoControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 31 || (code >= 127 && code <= 159)) return false;
  }
  return true;
}

const AllowedHostListSchema = z
  .string()
  .default("")
  .transform((value) =>
    value
      .split(",")
      .map((host) => host.trim().toLowerCase().replace(/\.$/, ""))
      .filter(Boolean),
  )
  .pipe(
    z
      .array(
        z
          .string()
          .max(253)
          .regex(
            /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
          ),
      )
      .max(100),
  );

const OptionalAbsoluteExecutableSchema = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z
    .string()
    .trim()
    .min(1)
    .refine(isAbsolute, "must be an absolute executable path")
    .optional(),
);

const EnvironmentSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    DATABASE_URL: z.url(),
    LANTERN_OPENAI_MODEL: z.string().trim().min(1).default("gpt-6-luna"),
    LANTERN_OPENAI_LARGE_MODEL: z.string().trim().min(1).default("gpt-6.1-sol"),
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
    LANTERN_EVE_AGENT_HOSTS_JSON: z.string().trim().optional(),
    LANTERN_EVE_HTTP_USERNAME: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .min(1)
        .max(200)
        .refine(
          (value) =>
            value.trim().length > 0 &&
            hasNoControlCharacters(value) &&
            !value.includes(":"),
          "invalid Basic username",
        )
        .optional(),
    ),
    LANTERN_EVE_HTTP_PASSWORD: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .min(1)
        .max(4096)
        .refine(
          (value) => value.trim().length > 0 && hasNoControlCharacters(value),
          "invalid Basic password",
        )
        .optional(),
    ),
    LANTERN_LOG_LEVEL: z.enum(lanternLogLevels).default("info"),
    LANTERN_METRICS_HOST: z.string().trim().min(1).default("127.0.0.1"),
    LANTERN_WORKER_METRICS_PORT: z.coerce
      .number()
      .int()
      .min(1)
      .max(65_535)
      .default(9465),
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.url().optional(),
    ),
    OTEL_SDK_DISABLED: z.enum(["true", "false"]).default("false"),
    LANTERN_AUDIT_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(3650)
      .default(180),
    LANTERN_WORKER_HEALTH_HOST: z.string().trim().min(1).default("127.0.0.1"),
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
    PAYLOAD_API_KEY: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    ),
    PAYLOAD_SERVER_URL: z.url().default("http://127.0.0.1:3211"),
    PAYLOAD_PUBLIC_URL: z.url().default("http://127.0.0.1:3211"),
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
    LANTERN_GA4_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_SEARCH_CONSOLE_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_APP_STORE_CONNECT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_APPTWEAK_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_APP_MARKET_MCP_COMMAND: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    ),
    LANTERN_APP_MARKET_MCP_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(300_000)
      .default(120_000),
    LANTERN_ASO_CONNECT_COMMAND: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    ),
    LANTERN_ASO_CONNECT_NODE_COMMAND: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    ),
    LANTERN_ASO_CONNECT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(300_000)
      .default(120_000),
    LANTERN_GOOGLE_PLAY_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_DITTOFEED_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_LIFECYCLE_MEASUREMENT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_GOOGLE_PLAY_MCP_COMMAND: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    ),
    LANTERN_FIREPANDA_COMMAND: OptionalAbsoluteExecutableSchema,
    LANTERN_FIREPANDA_LIGHTPANDA: OptionalAbsoluteExecutableSchema,
    LANTERN_FIREPANDA_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(60_000)
      .default(15_000),
    LANTERN_GOOGLE_PLAY_MCP_CONFIG_PATH: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    ),
    LANTERN_GOOGLE_PLAY_MCP_MANIFEST_REVISION: z
      .string()
      .trim()
      .min(1)
      .default(googlePlayMcpAdapterRevision),
    LANTERN_GOOGLE_PLAY_EXPORT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_DAYTONA_API_URL: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.url().optional(),
    ),
    LANTERN_DAYTONA_TARGET: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    ),
    LANTERN_DAYTONA_SNAPSHOT: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    ),
    LANTERN_DAYTONA_IMAGE: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    ),
    LANTERN_CODING_SANDBOX_POLL_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(300_000)
      .default(5_000),
    // Must exceed the provider delete wait (120s) so cleanup keeps its lease.
    LANTERN_CODING_SANDBOX_LEASE_MS: z.coerce
      .number()
      .int()
      .min(180_000)
      .max(3_600_000)
      .default(300_000),
    LANTERN_CODING_SANDBOX_HEARTBEAT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(60_000)
      .default(10_000),
    LANTERN_ARTIFACT_S3_URI: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().startsWith("s3://").optional(),
    ),
    LANTERN_ARTIFACT_S3_ENDPOINT: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.url().optional(),
    ),
    LANTERN_ARTIFACT_S3_REGION: z.string().trim().min(1).default("us-east-1"),
    LANTERN_ARTIFACT_S3_FORCE_PATH_STYLE: z
      .enum(["true", "false"])
      .default("false"),
    LANTERN_ARTIFACT_S3_SERVER_SIDE_ENCRYPTION: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.enum(["AES256", "aws:kms"]).optional(),
    ),
    LANTERN_ARTIFACT_S3_KMS_KEY_ID: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).optional(),
    ),
    LANTERN_MAX_OBJECT_ARTIFACT_BYTES: z.coerce
      .number()
      .int()
      .min(512 * 1_024)
      .max(1024 * 1_024 * 1_024)
      .default(64 * 1_024 * 1_024),
    LANTERN_CUSTOMER_VOICE_FEED_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_CUSTOMER_VOICE_FEED_ALLOWED_HOSTS: AllowedHostListSchema,
    LANTERN_CHATWOOT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_CHATWOOT_ALLOWED_HOSTS: AllowedHostListSchema,
    LANTERN_GROWTHBOOK_WRITE_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(15_000),
    LANTERN_GROWTHBOOK_WRITE_ALLOWED_HOSTS: AllowedHostListSchema,
    LANTERN_MASTODON_MENTIONS_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_GITHUB_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(30_000),
    LANTERN_ADPORT_TIMEOUT_MS: z.coerce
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
    LANTERN_SCHEDULER_POLL_MS: z.coerce
      .number()
      .int()
      .min(250)
      .max(60_000)
      .default(5_000),
    LANTERN_SCHEDULER_LEASE_MS: z.coerce
      .number()
      .int()
      .min(5_000)
      .max(3_600_000)
      .default(60_000),
    LANTERN_SCHEDULER_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(25),
  })
  .loose()
  .superRefine((value, context) => {
    if (
      (value.LANTERN_EVE_HTTP_USERNAME === undefined) !==
      (value.LANTERN_EVE_HTTP_PASSWORD === undefined)
    )
      context.addIssue({
        code: "custom",
        message: "Eve HTTP username and password must be configured together",
      });
  });

export type WorkerConfig = {
  nodeEnv: "development" | "test" | "production";
  databaseUrl: string;
  defaultModel: string;
  largeModel: string;
  inputPrice: bigint;
  outputPrice: bigint;
  largeInputPrice: bigint;
  largeOutputPrice: bigint;
  maxOutputTokens: number;
  eveAgentHosts: Readonly<Record<MarketingRoleId, string>>;
  eveHttpBasicAuth?: { username: string; password: string };
  logLevel: LanternLogLevel;
  metricsHost: string;
  metricsPort: number;
  otlpTraceEndpoint?: string;
  telemetryDisabled: boolean;
  auditRetentionDays: number;
  healthHost: string;
  healthPort: number;
  externalActionPollMs: number;
  externalActionLeaseMs: number;
  externalActionTimeoutMs: number;
  externalActionMaxAttempts: number;
  payloadApiKey?: string;
  payloadServerUrl: string;
  payloadPublicUrl: string;
  pageSpeedApiKey?: string;
  pageSpeedTimeoutMs: number;
  ga4TimeoutMs: number;
  searchConsoleTimeoutMs: number;
  appStoreConnectTimeoutMs: number;
  appTweakTimeoutMs: number;
  appMarketMcpCommand?: string;
  appMarketMcpTimeoutMs: number;
  asoConnectCommand?: string;
  asoConnectNodeCommand?: string;
  asoConnectTimeoutMs: number;
  googlePlayTimeoutMs: number;
  googlePlayMcpCommand?: string;
  firepandaCommand?: string;
  firepandaLightpandaCommand?: string;
  firepandaTimeoutMs: number;
  googlePlayMcpConfigPath?: string;
  googlePlayMcpManifestRevision: string;
  googlePlayExportTimeoutMs: number;
  dittofeedTimeoutMs: number;
  lifecycleMeasurementTimeoutMs: number;
  daytonaApiUrl?: string;
  daytonaTarget?: string;
  daytonaSnapshot?: string;
  daytonaImage?: string;
  codingSandboxPollMs: number;
  codingSandboxLeaseMs: number;
  codingSandboxHeartbeatMs: number;
  artifactS3Uri?: string;
  artifactS3Endpoint?: string;
  artifactS3Region: string;
  artifactS3ForcePathStyle: boolean;
  artifactS3ServerSideEncryption?: "AES256" | "aws:kms";
  artifactS3KmsKeyId?: string;
  maxObjectArtifactBytes: number;
  customerVoiceFeedTimeoutMs: number;
  customerVoiceFeedAllowedHosts: readonly string[];
  chatwootTimeoutMs: number;
  chatwootAllowedHosts: readonly string[];
  growthBookWriteTimeoutMs: number;
  growthBookWriteAllowedHosts: readonly string[];
  mastodonMentionsTimeoutMs: number;
  githubTimeoutMs: number;
  adportTimeoutMs: number;
  memoryProjectorPollMs: number;
  memoryProjectorLeaseMs: number;
  memoryProjectorBatchSize: number;
  memoryProjectorMaxAttempts: number;
  schedulerPollMs: number;
  schedulerLeaseMs: number;
  schedulerBatchSize: number;
};

export function loadWorkerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): WorkerConfig {
  const value = EnvironmentSchema.parse(environment);
  const eveAgentHosts = loadEveAgentHosts(environment);
  if (
    value.LANTERN_EVE_HTTP_USERNAME !== undefined &&
    Object.values(eveAgentHosts).some((host) => {
      const url = new URL(host);
      return (
        url.protocol !== "https:" &&
        !["127.0.0.1", "[::1]"].includes(url.hostname)
      );
    })
  )
    throw new Error(
      "Eve Basic authentication requires HTTPS or literal loopback hosts",
    );
  return {
    nodeEnv: value.NODE_ENV,
    databaseUrl: value.DATABASE_URL,
    defaultModel: value.LANTERN_OPENAI_MODEL,
    largeModel: value.LANTERN_OPENAI_LARGE_MODEL,
    inputPrice: value.LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS,
    outputPrice: value.LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS,
    largeInputPrice: value.LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS,
    largeOutputPrice:
      value.LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS,
    maxOutputTokens: value.LANTERN_OPENAI_MAX_OUTPUT_TOKENS,
    eveAgentHosts,
    ...(value.LANTERN_EVE_HTTP_USERNAME !== undefined &&
    value.LANTERN_EVE_HTTP_PASSWORD !== undefined
      ? {
          eveHttpBasicAuth: {
            username: value.LANTERN_EVE_HTTP_USERNAME,
            password: value.LANTERN_EVE_HTTP_PASSWORD,
          },
        }
      : {}),
    logLevel: value.LANTERN_LOG_LEVEL,
    metricsHost: value.LANTERN_METRICS_HOST,
    metricsPort: value.LANTERN_WORKER_METRICS_PORT,
    ...(value.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
      ? { otlpTraceEndpoint: value.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT }
      : {}),
    telemetryDisabled: value.OTEL_SDK_DISABLED === "true",
    auditRetentionDays: value.LANTERN_AUDIT_RETENTION_DAYS,
    healthHost: value.LANTERN_WORKER_HEALTH_HOST,
    healthPort: value.LANTERN_WORKER_HEALTH_PORT,
    externalActionPollMs: value.LANTERN_EXTERNAL_ACTION_POLL_MS,
    externalActionLeaseMs: value.LANTERN_EXTERNAL_ACTION_LEASE_MS,
    externalActionTimeoutMs: value.LANTERN_EXTERNAL_ACTION_TIMEOUT_MS,
    externalActionMaxAttempts: value.LANTERN_EXTERNAL_ACTION_MAX_ATTEMPTS,
    ...(value.PAYLOAD_API_KEY ? { payloadApiKey: value.PAYLOAD_API_KEY } : {}),
    payloadServerUrl: value.PAYLOAD_SERVER_URL,
    payloadPublicUrl: value.PAYLOAD_PUBLIC_URL,
    ...(value.LANTERN_PAGESPEED_API_KEY
      ? { pageSpeedApiKey: value.LANTERN_PAGESPEED_API_KEY }
      : {}),
    pageSpeedTimeoutMs: value.LANTERN_PAGESPEED_TIMEOUT_MS,
    ga4TimeoutMs: value.LANTERN_GA4_TIMEOUT_MS,
    searchConsoleTimeoutMs: value.LANTERN_SEARCH_CONSOLE_TIMEOUT_MS,
    appStoreConnectTimeoutMs: value.LANTERN_APP_STORE_CONNECT_TIMEOUT_MS,
    appTweakTimeoutMs: value.LANTERN_APPTWEAK_TIMEOUT_MS,
    ...(value.LANTERN_APP_MARKET_MCP_COMMAND
      ? { appMarketMcpCommand: value.LANTERN_APP_MARKET_MCP_COMMAND }
      : {}),
    appMarketMcpTimeoutMs: value.LANTERN_APP_MARKET_MCP_TIMEOUT_MS,
    ...(value.LANTERN_ASO_CONNECT_COMMAND
      ? { asoConnectCommand: value.LANTERN_ASO_CONNECT_COMMAND }
      : {}),
    ...(value.LANTERN_ASO_CONNECT_NODE_COMMAND
      ? { asoConnectNodeCommand: value.LANTERN_ASO_CONNECT_NODE_COMMAND }
      : {}),
    asoConnectTimeoutMs: value.LANTERN_ASO_CONNECT_TIMEOUT_MS,
    googlePlayTimeoutMs: value.LANTERN_GOOGLE_PLAY_TIMEOUT_MS,
    ...(value.LANTERN_FIREPANDA_COMMAND
      ? { firepandaCommand: value.LANTERN_FIREPANDA_COMMAND }
      : {}),
    ...(value.LANTERN_FIREPANDA_LIGHTPANDA
      ? { firepandaLightpandaCommand: value.LANTERN_FIREPANDA_LIGHTPANDA }
      : {}),
    firepandaTimeoutMs: value.LANTERN_FIREPANDA_TIMEOUT_MS,
    ...(value.LANTERN_GOOGLE_PLAY_MCP_COMMAND
      ? { googlePlayMcpCommand: value.LANTERN_GOOGLE_PLAY_MCP_COMMAND }
      : {}),
    ...(value.LANTERN_GOOGLE_PLAY_MCP_CONFIG_PATH
      ? { googlePlayMcpConfigPath: value.LANTERN_GOOGLE_PLAY_MCP_CONFIG_PATH }
      : {}),
    googlePlayMcpManifestRevision:
      value.LANTERN_GOOGLE_PLAY_MCP_MANIFEST_REVISION,
    googlePlayExportTimeoutMs: value.LANTERN_GOOGLE_PLAY_EXPORT_TIMEOUT_MS,
    dittofeedTimeoutMs: value.LANTERN_DITTOFEED_TIMEOUT_MS,
    lifecycleMeasurementTimeoutMs:
      value.LANTERN_LIFECYCLE_MEASUREMENT_TIMEOUT_MS,
    ...(value.LANTERN_DAYTONA_API_URL
      ? { daytonaApiUrl: value.LANTERN_DAYTONA_API_URL }
      : {}),
    ...(value.LANTERN_DAYTONA_TARGET
      ? { daytonaTarget: value.LANTERN_DAYTONA_TARGET }
      : {}),
    ...(value.LANTERN_DAYTONA_SNAPSHOT
      ? { daytonaSnapshot: value.LANTERN_DAYTONA_SNAPSHOT }
      : {}),
    ...(value.LANTERN_DAYTONA_IMAGE
      ? { daytonaImage: value.LANTERN_DAYTONA_IMAGE }
      : {}),
    codingSandboxPollMs: value.LANTERN_CODING_SANDBOX_POLL_MS,
    codingSandboxLeaseMs: value.LANTERN_CODING_SANDBOX_LEASE_MS,
    codingSandboxHeartbeatMs: value.LANTERN_CODING_SANDBOX_HEARTBEAT_MS,
    ...(value.LANTERN_ARTIFACT_S3_URI
      ? { artifactS3Uri: value.LANTERN_ARTIFACT_S3_URI }
      : {}),
    ...(value.LANTERN_ARTIFACT_S3_ENDPOINT
      ? { artifactS3Endpoint: value.LANTERN_ARTIFACT_S3_ENDPOINT }
      : {}),
    artifactS3Region: value.LANTERN_ARTIFACT_S3_REGION,
    artifactS3ForcePathStyle:
      value.LANTERN_ARTIFACT_S3_FORCE_PATH_STYLE === "true",
    ...(value.LANTERN_ARTIFACT_S3_SERVER_SIDE_ENCRYPTION
      ? {
          artifactS3ServerSideEncryption:
            value.LANTERN_ARTIFACT_S3_SERVER_SIDE_ENCRYPTION,
        }
      : {}),
    ...(value.LANTERN_ARTIFACT_S3_KMS_KEY_ID
      ? { artifactS3KmsKeyId: value.LANTERN_ARTIFACT_S3_KMS_KEY_ID }
      : {}),
    maxObjectArtifactBytes: value.LANTERN_MAX_OBJECT_ARTIFACT_BYTES,
    customerVoiceFeedTimeoutMs: value.LANTERN_CUSTOMER_VOICE_FEED_TIMEOUT_MS,
    customerVoiceFeedAllowedHosts:
      value.LANTERN_CUSTOMER_VOICE_FEED_ALLOWED_HOSTS,
    chatwootTimeoutMs: value.LANTERN_CHATWOOT_TIMEOUT_MS,
    chatwootAllowedHosts: value.LANTERN_CHATWOOT_ALLOWED_HOSTS,
    growthBookWriteTimeoutMs: value.LANTERN_GROWTHBOOK_WRITE_TIMEOUT_MS,
    growthBookWriteAllowedHosts: value.LANTERN_GROWTHBOOK_WRITE_ALLOWED_HOSTS,
    mastodonMentionsTimeoutMs: value.LANTERN_MASTODON_MENTIONS_TIMEOUT_MS,
    githubTimeoutMs: value.LANTERN_GITHUB_TIMEOUT_MS,
    adportTimeoutMs: value.LANTERN_ADPORT_TIMEOUT_MS,
    memoryProjectorPollMs: value.LANTERN_MEMORY_PROJECTOR_POLL_MS,
    memoryProjectorLeaseMs: value.LANTERN_MEMORY_PROJECTOR_LEASE_MS,
    memoryProjectorBatchSize: value.LANTERN_MEMORY_PROJECTOR_BATCH_SIZE,
    memoryProjectorMaxAttempts: value.LANTERN_MEMORY_PROJECTOR_MAX_ATTEMPTS,
    schedulerPollMs: value.LANTERN_SCHEDULER_POLL_MS,
    schedulerLeaseMs: value.LANTERN_SCHEDULER_LEASE_MS,
    schedulerBatchSize: value.LANTERN_SCHEDULER_BATCH_SIZE,
  };
}

function loadEveAgentHosts(
  environment: NodeJS.ProcessEnv,
): Readonly<Record<MarketingRoleId, string>> {
  const filePath = environment.LANTERN_EVE_AGENT_HOSTS_JSON_FILE?.trim();
  if (filePath) {
    try {
      return parseEveAgentHosts(readFileSync(filePath, "utf8"));
    } catch (error) {
      throw new Error(
        `Failed to read LANTERN_EVE_AGENT_HOSTS_JSON_FILE (${filePath})`,
        { cause: error },
      );
    }
  }
  return parseEveAgentHosts(environment.LANTERN_EVE_AGENT_HOSTS_JSON);
}

function parseEveAgentHosts(
  raw: string | undefined,
): Readonly<Record<MarketingRoleId, string>> {
  if (!raw) return defaultEveAgentHosts;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error("LANTERN_EVE_AGENT_HOSTS_JSON must be valid JSON", {
      cause: error,
    });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("LANTERN_EVE_AGENT_HOSTS_JSON must be an object");
  }
  const entries = Object.entries(parsed);
  const expected = new Set<string>(marketingRoleIds);
  for (const [roleId] of entries) {
    if (!expected.has(roleId)) {
      throw new Error(`Unknown Eve marketing role host: ${roleId}`);
    }
  }
  const hosts = {} as Record<MarketingRoleId, string>;
  for (const roleId of marketingRoleIds) {
    const rawUrl = (parsed as Record<string, unknown>)[roleId];
    if (typeof rawUrl !== "string") {
      throw new Error(`Missing Eve marketing role host: ${roleId}`);
    }
    const url = new URL(rawUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.pathname !== "/" && url.pathname !== "")
    ) {
      throw new Error(`Invalid Eve marketing role host URL for ${roleId}`);
    }
    hosts[roleId] = url.origin;
  }
  return Object.freeze(hosts);
}
