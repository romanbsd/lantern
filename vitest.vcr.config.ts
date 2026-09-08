import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/**/*.vcr.test.ts"],
    fileParallelism: false,
    maxWorkers: 1,
  },
});
