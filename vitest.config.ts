import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
    exclude: ["packages/ui/test/**"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "lcov"],
      include: ["packages/*/src/**", "apps/*/src/**"],
      exclude: [
        "packages/ui/**",
        "apps/cms/src/app/**",
        "**/src/index.ts",
        "packages/db/src/client.ts",
        "packages/db/src/migrate-cli.ts",
        "packages/db/src/schema.ts",
        // This store is exercised by the real-PostgreSQL suite. Include it in
        // coverage whenever that suite is enabled rather than grading its SQL
        // branches against a skipped integration test.
        ...(process.env.TEST_DATABASE_URL
          ? []
          : ["packages/db/src/budget-store.ts"]),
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
