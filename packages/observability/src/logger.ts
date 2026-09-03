import pino, {
  stdSerializers,
  type DestinationStream,
  type Logger,
} from "pino";
import { currentLogContext } from "./context.js";

export type LanternLogger = Logger;

export const lanternLogLevels = [
  "trace",
  "debug",
  "info",
  "warn",
  "error",
  "fatal",
  "silent",
] as const;
export type LanternLogLevel = (typeof lanternLogLevels)[number];

export function parseLogLevel(value: string | undefined): LanternLogLevel {
  const candidate = value?.trim();
  if (!candidate) return "info";
  if (!lanternLogLevels.includes(candidate as LanternLogLevel)) {
    throw new Error(
      `LANTERN_LOG_LEVEL must be one of: ${lanternLogLevels.join(", ")}`,
    );
  }
  return candidate as LanternLogLevel;
}

export type LoggerConfiguration = {
  service: string;
  environment?: string;
  level?: string;
  version?: string;
  destination?: DestinationStream;
};

const redactPaths = [
  "authorization",
  "cookie",
  "password",
  "secret",
  "token",
  "apiKey",
  "api_key",
  "headers.authorization",
  "headers.cookie",
  "headers.set-cookie",
  "req.headers.authorization",
  "req.headers.cookie",
  "res.headers.set-cookie",
  "config.secret",
  "config.token",
  "config.apiKey",
  "environment.OPENAI_API_KEY",
  "environment.LANTERN_PAGESPEED_API_KEY",
  "environment.PAYLOAD_API_KEY",
  ...["password", "passwd", "secret", "token", "apiKey", "api_key"].flatMap(
    (key) => [`*.${key}`, `*.*.${key}`, `*.*.*.${key}`],
  ),
];

export function createLogger(configuration: LoggerConfiguration): Logger {
  const options = {
    name: configuration.service,
    level: configuration.level ?? process.env.LANTERN_LOG_LEVEL ?? "info",
    base: {
      service: configuration.service,
      environment:
        configuration.environment ?? process.env.NODE_ENV ?? "development",
      ...(configuration.version ? { version: configuration.version } : {}),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label: string) => ({ level: label }),
    },
    mixin: () => currentLogContext(),
    serializers: {
      err: stdSerializers.err,
      error: stdSerializers.err,
      originalError: stdSerializers.err,
    },
    redact: {
      paths: redactPaths,
      censor: "[REDACTED]",
    },
  };
  return configuration.destination
    ? pino(options, configuration.destination)
    : pino(options);
}
