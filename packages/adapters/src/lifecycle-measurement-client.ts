import type { LanternLogger } from "@lantern/observability";

import {
  GrowthBookLifecycleMeasurementResultsClient,
  parseGrowthBookMeasurementCredential,
} from "./growthbook-measurement-results.js";
import {
  HttpLifecycleMeasurementResultsClient,
  parseLifecycleMeasurementResultsCredential,
  type LifecycleMeasurementResultsPort,
} from "./lifecycle-measurement-results.js";

export type LifecycleMeasurementClientInput = {
  provider: string;
  credentialRaw: string;
  timeoutMs: number;
  fetchImplementation?: typeof fetch;
  logger?: LanternLogger;
};

/** One construction seam for provider-native measurement readers. */
export function createLifecycleMeasurementResultsClient(
  input: LifecycleMeasurementClientInput,
): LifecycleMeasurementResultsPort {
  if (input.provider === "growthbook") {
    return new GrowthBookLifecycleMeasurementResultsClient(
      parseGrowthBookMeasurementCredential(input.credentialRaw),
      input.timeoutMs,
      input.fetchImplementation,
      input.logger,
    );
  }
  return new HttpLifecycleMeasurementResultsClient(
    parseLifecycleMeasurementResultsCredential(input.credentialRaw),
    input.timeoutMs,
    input.fetchImplementation,
    input.logger,
  );
}
