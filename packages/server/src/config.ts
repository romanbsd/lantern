import { z } from "zod";
import { lanternLogLevels } from "@lantern/observability";

const optionalRotatedSecret = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(32).optional(),
);

const EnvironmentSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    DATABASE_URL: z.url(),
    BETTER_AUTH_SECRET: z.string().min(32),
    LANTERN_PUBLIC_URL: z.url(),
    LANTERN_PORT: z.coerce.number().int().positive().max(65_535).default(3210),
    LANTERN_HOST: z.string().default("127.0.0.1"),
    LANTERN_SIGNUP_ENABLED: z.enum(["true", "false"]).default("false"),
    LANTERN_AUTH_SMTP_URL: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().min(1).optional(),
    ),
    LANTERN_AUTH_EMAIL_FROM: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.email().optional(),
    ),
    LANTERN_TRUSTED_ORIGINS: z.string().optional(),
    LANTERN_LOG_LEVEL: z.enum(lanternLogLevels).default("info"),
    LANTERN_METRICS_HOST: z.string().trim().min(1).default("127.0.0.1"),
    LANTERN_METRICS_PORT: z.coerce
      .number()
      .int()
      .min(1)
      .max(65_535)
      .default(9464),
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
    LANTERN_UNIFAPI_MAX_CALL_MICROS: z
      .string()
      .regex(/^[1-9][0-9]*$/)
      .default("1000000"),
    LANTERN_CMS_COMMAND_SECRET: z.string().min(32),
    LANTERN_CMS_COMMAND_PREVIOUS_SECRET: optionalRotatedSecret,
    LANTERN_CMS_SERVICE_ID: z
      .string()
      .regex(/^[a-z][a-z0-9-]{2,63}$/u)
      .default("payload-cms"),
    LANTERN_OPENSOUL_SIGNING_SECRET: z.string().min(32),
    LANTERN_OPENSOUL_PREVIOUS_SIGNING_SECRET: optionalRotatedSecret,
    LANTERN_OPENSOUL_SERVICE_ID: z
      .string()
      .regex(/^[a-z][a-z0-9-]{2,63}$/u)
      .default("opensoul"),
    PAYLOAD_PUBLIC_URL: z.url().default("http://127.0.0.1:3211"),
    LANTERN_OPERATOR_COMPANY_ID: z
      .uuid()
      .default("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
  })
  .loose();

export type ServerConfig = {
  nodeEnv: "development" | "test" | "production";
  databaseUrl: string;
  authSecret: string;
  publicUrl: string;
  port: number;
  host: string;
  signupEnabled: boolean;
  authEmail?: { smtpUrl: string; from: string };
  trustedOrigins: readonly string[];
  logLevel: string;
  metricsHost: string;
  metricsPort: number;
  otlpTraceEndpoint?: string;
  telemetryDisabled: boolean;
  auditRetentionDays: number;
  unifapiMaxCallMicros: string;
  cmsCommandSecrets: readonly string[];
  cmsServiceId: string;
  openSoulSigningSecrets: readonly string[];
  openSoulServiceId: string;
  payloadPublicUrl: string;
  operatorCompanyId: string;
};

export function loadConfig(
  environment: NodeJS.ProcessEnv = process.env,
): ServerConfig {
  const value = EnvironmentSchema.parse(environment);
  if (
    (value.LANTERN_AUTH_SMTP_URL === undefined) !==
    (value.LANTERN_AUTH_EMAIL_FROM === undefined)
  )
    throw new Error(
      "LANTERN_AUTH_SMTP_URL and LANTERN_AUTH_EMAIL_FROM must be configured together",
    );
  if (value.LANTERN_SIGNUP_ENABLED === "true" && !value.LANTERN_AUTH_SMTP_URL)
    throw new Error(
      "LANTERN_SIGNUP_ENABLED requires authentication email delivery",
    );
  const origin = new URL(value.LANTERN_PUBLIC_URL).origin;
  const trustedOrigins = [origin];
  if (value.LANTERN_TRUSTED_ORIGINS) {
    for (const rawOrigin of value.LANTERN_TRUSTED_ORIGINS.split(",")) {
      const trimmed = rawOrigin.trim();
      if (!trimmed) continue;
      let candidate: URL;
      try {
        candidate = new URL(trimmed);
      } catch (error) {
        throw new Error(
          `LANTERN_TRUSTED_ORIGINS must be http(s) URLs: ${trimmed}`,
          { cause: error },
        );
      }
      if (candidate.protocol !== "https:" && candidate.protocol !== "http:") {
        throw new Error(
          `LANTERN_TRUSTED_ORIGINS must be http(s) URLs: ${trimmed}`,
        );
      }
      if (value.NODE_ENV === "production" && candidate.protocol !== "https:") {
        throw new Error("LANTERN_TRUSTED_ORIGINS must use HTTPS in production");
      }
      trustedOrigins.push(candidate.origin);
    }
  }
  if (value.NODE_ENV === "production" && !origin.startsWith("https://")) {
    throw new Error("LANTERN_PUBLIC_URL must use HTTPS in production");
  }
  return {
    nodeEnv: value.NODE_ENV,
    databaseUrl: value.DATABASE_URL,
    authSecret: value.BETTER_AUTH_SECRET,
    publicUrl: value.LANTERN_PUBLIC_URL,
    port: value.LANTERN_PORT,
    host: value.LANTERN_HOST,
    signupEnabled: value.LANTERN_SIGNUP_ENABLED === "true",
    ...(value.LANTERN_AUTH_SMTP_URL && value.LANTERN_AUTH_EMAIL_FROM
      ? {
          authEmail: {
            smtpUrl: value.LANTERN_AUTH_SMTP_URL,
            from: value.LANTERN_AUTH_EMAIL_FROM,
          },
        }
      : {}),
    trustedOrigins: [...new Set(trustedOrigins)],
    logLevel: value.LANTERN_LOG_LEVEL,
    metricsHost: value.LANTERN_METRICS_HOST,
    metricsPort: value.LANTERN_METRICS_PORT,
    ...(value.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
      ? { otlpTraceEndpoint: value.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT }
      : {}),
    telemetryDisabled: value.OTEL_SDK_DISABLED === "true",
    auditRetentionDays: value.LANTERN_AUDIT_RETENTION_DAYS,
    unifapiMaxCallMicros: value.LANTERN_UNIFAPI_MAX_CALL_MICROS,
    cmsCommandSecrets: [
      value.LANTERN_CMS_COMMAND_SECRET,
      ...(value.LANTERN_CMS_COMMAND_PREVIOUS_SECRET
        ? [value.LANTERN_CMS_COMMAND_PREVIOUS_SECRET]
        : []),
    ],
    cmsServiceId: value.LANTERN_CMS_SERVICE_ID,
    openSoulSigningSecrets: [
      value.LANTERN_OPENSOUL_SIGNING_SECRET,
      ...(value.LANTERN_OPENSOUL_PREVIOUS_SIGNING_SECRET
        ? [value.LANTERN_OPENSOUL_PREVIOUS_SIGNING_SECRET]
        : []),
    ],
    openSoulServiceId: value.LANTERN_OPENSOUL_SERVICE_ID,
    payloadPublicUrl: value.PAYLOAD_PUBLIC_URL,
    operatorCompanyId: value.LANTERN_OPERATOR_COMPANY_ID,
  };
}
