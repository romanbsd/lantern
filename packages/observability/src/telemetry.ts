import {
  SpanStatusCode,
  context as otelContext,
  metrics,
  trace,
  type Attributes,
} from "@opentelemetry/api";
import { PrometheusExporter } from "@opentelemetry/exporter-prometheus";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import type { SpanProcessor } from "@opentelemetry/sdk-trace-base";
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
} from "@opentelemetry/semantic-conventions";
import { withLogContext } from "./context.js";

const scopeName = "lantern";
const counters = new Map<
  string,
  ReturnType<ReturnType<typeof metrics.getMeter>["createCounter"]>
>();
const histograms = new Map<
  string,
  ReturnType<ReturnType<typeof metrics.getMeter>["createHistogram"]>
>();

export type TelemetryRuntime = {
  metricsUrl: string | null;
  shutdown: () => Promise<void>;
};

export type TelemetryConfiguration = {
  service: string;
  environment?: string;
  version?: string;
  metricsHost?: string;
  metricsPort?: number;
  otlpTraceEndpoint?: string;
  disabled?: boolean;
};

export type TelemetrySpan = {
  traceId?: string;
  spanId?: string;
  setAttribute(key: string, value: string | number | boolean): void;
  end(error?: unknown): void;
};

export function startTelemetry(
  configuration: TelemetryConfiguration,
): TelemetryRuntime {
  if (configuration.disabled) {
    return { metricsUrl: null, shutdown: () => Promise.resolve() };
  }
  const host = configuration.metricsHost ?? "127.0.0.1";
  const port = configuration.metricsPort ?? 9464;
  const prometheus = new PrometheusExporter({
    host,
    port,
    endpoint: "/metrics",
  });
  const traceExporter = configuration.otlpTraceEndpoint
    ? new OTLPTraceExporter({ url: configuration.otlpTraceEndpoint })
    : undefined;
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: configuration.service,
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]:
        configuration.environment ?? process.env.NODE_ENV ?? "development",
      ...(configuration.version
        ? { [ATTR_SERVICE_VERSION]: configuration.version }
        : {}),
    }),
    metricReaders: [prometheus],
    logRecordProcessors: [],
    ...(traceExporter
      ? { traceExporter }
      : { spanProcessors: [discardingSpanProcessor] }),
  });
  sdk.start();
  return {
    metricsUrl: `http://${host}:${String(port)}/metrics`,
    shutdown: () => sdk.shutdown(),
  };
}

export async function withTelemetrySpan<T>(
  name: string,
  attributes: Attributes,
  operation: () => Promise<T>,
): Promise<T> {
  return trace
    .getTracer(scopeName)
    .startActiveSpan(name, { attributes }, async (span) => {
      const context = span.spanContext();
      try {
        return await withLogContext(
          trace.isSpanContextValid(context)
            ? { traceId: context.traceId, spanId: context.spanId }
            : {},
          operation,
        );
      } catch (error) {
        span.recordException(
          error instanceof Error
            ? error
            : new Error("Non-Error telemetry failure", { cause: error }),
        );
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    });
}

export function startTelemetrySpan(
  name: string,
  attributes: Attributes = {},
  parent?: { traceId: string; spanId: string; traceFlags: number },
): TelemetrySpan {
  const parentSpanContext = parent
    ? {
        traceId: parent.traceId,
        spanId: parent.spanId,
        traceFlags: parent.traceFlags,
        isRemote: true,
      }
    : undefined;
  const parentContext =
    parentSpanContext && trace.isSpanContextValid(parentSpanContext)
      ? trace.setSpanContext(otelContext.active(), {
          ...parentSpanContext,
        })
      : undefined;
  const span = trace
    .getTracer(scopeName)
    .startSpan(name, { attributes }, parentContext);
  const context = span.spanContext();
  const validContext = trace.isSpanContextValid(context);
  let ended = false;
  return {
    ...(validContext
      ? { traceId: context.traceId, spanId: context.spanId }
      : {}),
    setAttribute(key, value) {
      if (ended) return;
      span.setAttribute(key, value);
    },
    end(error) {
      if (ended) return;
      ended = true;
      if (error !== undefined) {
        span.recordException(
          error instanceof Error
            ? error
            : new Error("Non-Error telemetry failure", { cause: error }),
        );
        span.setStatus({ code: SpanStatusCode.ERROR });
      }
      span.end();
    },
  };
}

export function addTelemetryCounter(
  name: string,
  value = 1,
  attributes: Attributes = {},
): void {
  let counter = counters.get(name);
  if (!counter) {
    counter = metrics.getMeter(scopeName).createCounter(name);
    counters.set(name, counter);
  }
  counter.add(value, attributes);
}

export function recordTelemetryHistogram(
  name: string,
  value: number,
  attributes: Attributes = {},
): void {
  let histogram = histograms.get(name);
  if (!histogram) {
    histogram = metrics.getMeter(scopeName).createHistogram(name);
    histograms.set(name, histogram);
  }
  histogram.record(value, attributes);
}

const discardingSpanProcessor: SpanProcessor = {
  onStart: () => undefined,
  onEnd: () => undefined,
  shutdown: () => Promise.resolve(),
  forceFlush: () => Promise.resolve(),
};
