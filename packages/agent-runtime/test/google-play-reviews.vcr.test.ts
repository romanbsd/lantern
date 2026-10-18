import {
  GooglePlayReviewSensor,
  googlePlayPublisherScope,
} from "@lantern/adapters";
import type {
  CollectionCursor,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import {
  customerVoiceCheckpointStream,
  type CustomerVoiceItemState,
} from "@lantern/db";
import { describe, expect, it } from "vitest";
import {
  googlePlayReviewsVcrAccessToken,
  googlePlayReviewsVcrAccountIdentity,
  googlePlayReviewsVcrFetch,
  withGooglePlayReviewsVcr,
} from "../../adapters/test/support/google-play-reviews-vcr.js";
import {
  CustomerVoiceSensorRegistry,
  createCustomerVoiceCollectionHandler,
} from "../src/customer-voice-collection.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";

describe(
  "Google Play reviews recorded collection integration",
  { concurrent: false },
  () => {
    it("records a privacy-safe no-data checkpoint through the runtime handler", async () => {
      const accessToken = await googlePlayReviewsVcrAccessToken();
      const accountIdentity = googlePlayReviewsVcrAccountIdentity();
      const packageName = accountIdentity.slice("applications/".length);
      const store = memoryStore();
      const sensors = new CustomerVoiceSensorRegistry();
      sensors.register(
        "google-play-console",
        () =>
          new GooglePlayReviewSensor(
            { getAccessToken: async () => accessToken },
            30_000,
            googlePlayReviewsVcrFetch,
          ),
      );
      const handler = createCustomerVoiceCollectionHandler({
        connections: {
          get: async () => googlePlayConnection(accountIdentity),
        },
        store,
        sensors,
        loadConfiguration: async () => ({
          productSummary: "Recorded Spore Google Play reviews fixture.",
          platforms: ["android"],
          packageIdentifiers: {
            iosBundleId: null,
            androidPackageName: packageName,
          },
          hosts: { primary: null, additional: [] },
          stores: { appleAppId: null, googlePlayPackage: packageName },
          analytics: {
            ga4PropertyId: null,
            searchConsoleSiteUrl: null,
            firstPartyAnalyticsId: null,
          },
          locales: { primary: "en-US", supported: ["en-US"] },
          repositories: [],
          goals: [],
          rolePackVersions: {},
          policyVersions: {},
        }),
        now: () => new Date("2026-09-08T16:00:00Z"),
      });

      const output = await withGooglePlayReviewsVcr(() =>
        handler({
          run: googlePlayRun(accountIdentity),
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        }),
      );

      expect(store.items).toEqual([]);
      expect(store.failures).toEqual([]);
      expect(store.cursor).toMatchObject({
        provider: "google-play-console",
        applicationId,
        stream: customerVoiceCheckpointStream(
          `customer_voice.app_review.${connectionId}`,
          accountIdentity,
        ),
        status: "healthy",
        watermarkAt: null,
      });
      expect(output).toMatchObject({
        provider: "google-play-console",
        stream: customerVoiceCheckpointStream(
          `customer_voice.app_review.${connectionId}`,
          accountIdentity,
        ),
        pageCount: 1,
        itemCount: 0,
        changedCount: 0,
        suppressedCount: 0,
        truncated: false,
      });
    }, 45_000);
  },
);

function googlePlayConnection(accountIdentity: string): IntegrationConnection {
  return {
    id: connectionId,
    type: "integration_connection",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-08T00:00:00Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    scope: "application",
    provider: "google-play-console",
    displayName: "Recorded Google Play reviews",
    capabilities: ["evidence.collect.customer_voice"],
    secretRef: "SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
    grantedScopes: [googlePlayPublisherScope],
    accountIdentity,
    manifestRevision: "vcr-v1",
    enabled: true,
    health: { status: "healthy", code: null, message: null, retryAt: null },
    lastCheckedAt: "2026-09-08T00:00:00Z",
    updatedAt: "2026-09-08T00:00:00Z",
  };
}

function googlePlayRun(accountIdentity: string): Run {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    type: "run",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-08T15:59:00Z",
    createdBy: { kind: "service", id: "scheduler" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    parentRunId: null,
    role: "researcher",
    capability: "evidence.collect.customer_voice",
    status: "running",
    input: {
      connectionId,
      provider: "google-play-console",
      expectedAccountIdentity: accountIdentity,
      pageSize: 25,
      pageLimit: 2,
      itemLimit: 100,
      freshnessHours: 24,
      sensitiveTerms: [],
    },
    output: null,
    error: null,
    requestedBy: { kind: "service", id: "scheduler" },
    startedAt: "2026-09-08T16:00:00Z",
    completedAt: null,
  };
}

function memoryStore() {
  const store = {
    cursor: null as CollectionCursor | null,
    items: [] as CustomerVoiceItemState[],
    failures: [] as CollectionCursor[],
    getCursor: async () => store.cursor,
    recordItem: async (value: CustomerVoiceItemState) => {
      store.items.push(value);
      return "created" as const;
    },
    recordCollectionSuccess: async (value: CollectionCursor) => {
      store.cursor = value;
      return value;
    },
    recordCollectionFailure: async (value: CollectionCursor) => {
      store.failures.push(value);
      store.cursor = value;
      return value;
    },
  };
  return store;
}
