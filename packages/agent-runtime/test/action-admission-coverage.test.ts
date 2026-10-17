import { describe, expect, it, vi } from "vitest";
import { createDatabaseClient } from "@lantern/db";
import { createLogger } from "@lantern/observability";
import {
  mastodonAutonomyProfile,
  mastodonPublicationCapability,
} from "@lantern/contracts";
import type { LifecycleDeliveryPort } from "@lantern/adapters";
import {
  ExternalActionAdapterRegistry,
  registerAsoConnectPublicationActionAdapter,
  registerChatwootSupportActionAdapter,
  registerGooglePlayOpenTestingActionAdapter,
  registerGooglePlayPublicationActionAdapter,
  registerGooglePlayReleaseSubmissionActionAdapter,
  registerGrowthBookExperimentActionAdapter,
  registerLifecycleDeliveryActionAdapter,
  registerPayloadDraftActionAdapter,
  registerPayloadPublicationActionAdapter,
  registerSocialPublisherActionAdapter,
} from "../src/index.js";

describe("explicit action admission coverage", () => {
  it.each([
    undefined,
    {},
    { policyAdmission: "invented_profile" },
    { policyAdmission: mastodonAutonomyProfile },
  ])(
    "rejects missing or false coverage %j without enabling an adapter",
    (options) => {
      const registry = new ExternalActionAdapterRegistry();
      const execute = vi.fn();
      expect(() =>
        registry.register("new.provider.write", { execute }, options as never),
      ).toThrow(/admission/i);
      expect(registry.capabilities()).toEqual([]);
      expect(registry.resolve("new.provider.write")).toBeNull();
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it("cannot downgrade Mastodon admission to approval-only", () => {
    const registry = new ExternalActionAdapterRegistry();
    expect(() =>
      registry.register(
        mastodonPublicationCapability,
        { execute: vi.fn() },
        {
          policyAdmission: "approval_only",
        },
      ),
    ).toThrow(/admission/i);
    expect(registry.capabilities()).toEqual([]);
  });

  it("reports defensive sorted metadata while preserving retry and shutdown declarations", () => {
    const registry = new ExternalActionAdapterRegistry();
    const options = {
      policyAdmission: "approval_only" as const,
      retryAfterExpiredLease: true,
      shutdownSafe: true,
    };
    registry.register("z.pause", { execute: vi.fn() }, options);
    registry.register(
      "a.write",
      { execute: vi.fn() },
      { policyAdmission: "approval_only" },
    );
    options.shutdownSafe = false;
    const result = registry.admissionCoverage();
    expect(result).toEqual([
      { capability: "a.write", policyAdmission: "approval_only" },
      { capability: "z.pause", policyAdmission: "approval_only" },
    ]);
    result[0]!.capability = "changed";
    expect(registry.admissionCoverage()[0]!.capability).toBe("a.write");
    expect(registry.retryAfterExpiredLeaseCapabilities()).toEqual(["z.pause"]);
    expect(registry.shutdownSafeCapabilities()).toEqual(["z.pause"]);
  });

  it("inventories every production registration without connecting to providers", async () => {
    // These real registration helpers must be lazy. A database query, credential
    // resolution or provider call here is a regression, not part of this fixture.
    const database = createDatabaseClient(
      "postgres://fixture:fixture@127.0.0.1:1/lantern_test",
    );
    const registry = new ExternalActionAdapterRegistry();
    const logger = createLogger({ service: "test", level: "silent" });
    const cli = { command: "not-an-executable", timeoutMs: 10, logger };
    const hosts = { allowedHosts: ["provider.example.invalid"], timeoutMs: 10 };
    const execute = vi.fn();
    const port = new Proxy({} as LifecycleDeliveryPort, {
      get() {
        throw new Error("Registration must not use the delivery port");
      },
    });
    try {
      registerPayloadDraftActionAdapter(registry, { execute });
      registerPayloadPublicationActionAdapter(registry, { execute });
      registerAsoConnectPublicationActionAdapter(
        registry,
        database,
        {},
        cli,
        logger,
      );
      registerGooglePlayPublicationActionAdapter(
        registry,
        database,
        {},
        cli,
        logger,
      );
      registerGooglePlayReleaseSubmissionActionAdapter(
        registry,
        database,
        {},
        cli,
      );
      registerGooglePlayOpenTestingActionAdapter(registry, database, {}, cli);
      registerGrowthBookExperimentActionAdapter(
        registry,
        database,
        {},
        hosts,
        logger,
      );
      registerChatwootSupportActionAdapter(
        registry,
        database,
        {},
        hosts,
        logger,
      );
      registerLifecycleDeliveryActionAdapter(
        registry,
        database,
        {},
        port,
        vi.fn(),
      );
      registerSocialPublisherActionAdapter(
        registry,
        database,
        {},
        { timeoutMs: 10 },
        logger,
      );
      expect(registry.admissionCoverage()).toEqual([
        {
          capability: "aso.listing.publish.aso_connect",
          policyAdmission: "approval_only",
        },
        {
          capability: "growthbook.experiment_actions",
          policyAdmission: "approval_only",
        },
        { capability: "lifecycle.delivery", policyAdmission: "approval_only" },
        {
          capability: "lifecycle.delivery.observe",
          policyAdmission: "approval_only",
        },
        {
          capability: "lifecycle.delivery.pause",
          policyAdmission: "approval_only",
        },
        {
          capability: "payload_content_draft",
          policyAdmission: "approval_only",
        },
        {
          capability: "payload_content_publication",
          policyAdmission: "approval_only",
        },
        {
          capability: "release.promote.google_play.open_testing",
          policyAdmission: "approval_only",
        },
        {
          capability: "release.submit.google_play",
          policyAdmission: "approval_only",
        },
        {
          capability: "social.publication.publish.mastodon",
          policyAdmission: "mastodon_public_text_v1",
        },
        {
          capability: "store_listing.publish.google_play",
          policyAdmission: "approval_only",
        },
        {
          capability: "support.chatwoot.human_assist",
          policyAdmission: "approval_only",
        },
      ]);
      expect(execute).not.toHaveBeenCalled();
      expect(registry.shutdownSafeCapabilities()).toEqual([
        "lifecycle.delivery.observe",
        "lifecycle.delivery.pause",
      ]);
    } finally {
      await database.close();
    }
  });
});
