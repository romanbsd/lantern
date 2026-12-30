import { defineConfig } from "vitest/config";

export default defineConfig({
  // Match the host's Eve imports and the root restart harness even when pnpm
  // installs distinct peer contexts for the CLI and the role workspaces.
  resolve: { dedupe: ["eve"] },
  test: {
    include: [
      "packages/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.tsx",
      "scripts/test/**/*.test.ts",
    ],
    exclude: [
      "**/*.vcr.test.ts",
      ...(process.env.LANTERN_INTEGRATION_TESTS === "1"
        ? []
        : [
            "packages/agent-runtime/test/social-publisher-admission.integration.test.ts",
          ]),
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "lcov"],
      include: ["packages/*/src/**", "apps/*/src/**"],
      exclude: [
        "apps/cms/src/app/**",
        "apps/cms/src/components/LanternDashboard.tsx",
        "apps/cms/src/lantern-dashboard-store.ts",
        "apps/cms/src/components/AgentDetailView.tsx",
        "apps/cms/src/components/AgentDetailContent.tsx",
        "apps/cms/src/components/AgentsFleetView.tsx",
        "apps/cms/src/components/AgentsNavLink.tsx",
        "**/src/index.ts",
        "packages/db/src/client.ts",
        "packages/db/src/migrate-cli.ts",
        "packages/db/src/provision-roles-cli.ts",
        "packages/eve-fleet/src/cli.ts",
        "packages/db/src/schema.ts",
        "packages/company-model/src/generated.ts",
        "packages/core/src/canonical-json.ts",
        "packages/agent-runtime/src/worker.ts",
        "packages/agent-runtime/src/queue-init.ts",
        "packages/agent-runtime/src/marketing.ts",
        "packages/agent-runtime/src/store.ts",
        "packages/agent-runtime/src/transport.ts",
        "packages/memory/src/types.ts",
        // This store is exercised by the real-PostgreSQL suite. Include it in
        // coverage whenever that suite is enabled rather than grading its SQL
        // branches against a skipped integration test.
        ...(process.env.LANTERN_INTEGRATION_TESTS === "1"
          ? []
          : [
              "packages/db/src/budget-store.ts",
              // Its SQL branches are exercised by the guarded operational-alert triage PG matrix.
              "packages/db/src/operational-alert-triage-store.ts",
              // Workspace and grant atomicity is covered by the guarded real-PG suite.
              "packages/db/src/account-access-store.ts",
              "packages/db/src/account-application-store.ts",
              // Exercised against real PostgreSQL, including quota lock races.
              "packages/db/src/apptweak-credit-store.ts",
              "packages/db/src/application-economics-store.ts",
              "packages/db/src/run-store.ts",
              "packages/db/src/company-event-store.ts",
              "packages/db/src/dashboard-store.ts",
              "packages/db/src/evidence-store.ts",
              "packages/db/src/external-action-store.ts",
              "packages/db/src/external-action-admission-store.ts",
              "packages/db/src/external-action-admission-read-store.ts",
              "packages/db/src/mastodon-dispatch-store.ts",
              "packages/db/src/mastodon-recovery-acceptance-store.ts",
              "packages/db/src/mastodon-dispatch-gap-store.ts",
              "packages/db/src/opportunity-planning-store.ts",
              "packages/db/src/campaign-store.ts",
              "packages/db/src/eve-fleet-store.ts",
              "packages/db/src/customer-voice-store.ts",
              "packages/db/src/support-event-store.ts",
              // Covered by guarded real-PG grant/dispatch suites, not unit fakes.
              "packages/db/src/support-acknowledgement-store.ts",
              "packages/db/src/support-investigation-store.ts",
              "packages/db/src/store-listing-store.ts",
              // Observed plan/readout policy is exercised by guarded real-PG suites.
              "packages/db/src/store-conversion-plan-store.ts",
              "packages/db/src/store-conversion-readout-store.ts",
              // Draft protocol eligibility is exercised by its guarded real-PG journey.
              "packages/db/src/play-listing-observation-plan-store.ts",
              // Intent preparation, binding, readout and publication holds use real-PG assertions.
              "packages/db/src/play-listing-prospective-store.ts",
              "packages/db/src/listing-intent-store.ts",
              "packages/db/src/listing-publication-guard.ts",
              "packages/db/src/product-feedback-store.ts",
              "packages/db/src/social-export-store.ts",
              "packages/db/src/release-train-store.ts",
              "packages/db/src/lifecycle-delivery-store.ts",
              "packages/db/src/lifecycle-measurement-store.ts",
              "packages/db/src/lifecycle-measurement-ingest.ts",
              "packages/db/src/memory-recall-quality-store.ts",
              "packages/db/src/product-roadmap-decision-store.ts",
              // Transaction-only roadmap primitives share the store's real-PG gate.
              "packages/db/src/feedback-roadmap-admission.ts",
              "packages/db/src/product-goal-link.ts",
              "packages/db/src/product-goal-commitment-store.ts",
              "packages/db/src/social-listening-store.ts",
              "packages/db/src/repository-ci-evidence-store.ts",
              "packages/db/src/paid-media-reconciliation-store.ts",
              "packages/db/src/capability-autonomy-store.ts",
              "packages/db/src/capability-reliability-store.ts",
              "packages/db/src/support-product-signal-store.ts",
              "packages/db/src/support-roadmap-lineage-read.ts",
              "packages/db/src/coding-sandbox-store.ts",
              "packages/db/src/attribution-confidence-store.ts",
              "packages/db/src/billed-tool-call-store.ts",
              "packages/db/src/billed-tool-admission.ts",
              "packages/db/src/billed-tool-admission-read-store.ts",
              "packages/db/src/billed-tool-recovery-store.ts",
              "packages/db/src/billed-tool-recovery-queue-store.ts",
              "packages/db/src/billed-tool-recovery-history-store.ts",
              "packages/db/src/billed-tool-diagnostic-store.ts",
              "packages/db/src/billed-tool-evidence-store.ts",
              "packages/db/src/posthog-contract-coverage-store.ts",
              "packages/db/src/release-object-locks.ts",
              "packages/db/src/social-publisher-reservation-store.ts",
              "packages/publishing/src/creative-variant-store.ts",
              "packages/memory/src/postgres-memory.ts",
              "packages/agent-runtime/src/pg-boss-transport.ts",
            ]),
      ],
      thresholds: {
        lines: 85,
        functions: 85,
        branches: 80,
        statements: 85,
      },
    },
  },
});
