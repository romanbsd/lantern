// Shared implementation lives in the versioned opencodereview skill package.
import { reviewDependencies } from "./opencodereview-skill.mjs";
import { repositoryRoot, isMain, resolveRange } from "./development-lib.mjs";
import * as shared from "../skills/opencodereview/scripts/review-slice.mjs";
export {
  createReviewContext,
  validateReviewContext,
  classifyReview,
  parseReviewOptions,
  reviewExitCode,
} from "../skills/opencodereview/scripts/review-slice.mjs";
/**
 * @param {Parameters<typeof shared.reviewSlice>[0]} options
 * @param {import("./opencodereview-skill.mjs").LanternReviewDependencies} dependencies
 */
export function reviewSlice(options, dependencies = {}) {
  return shared.reviewSlice(
    options,
    reviewDependencies(dependencies.root ?? repositoryRoot, dependencies),
  );
}
if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (!args.includes("--help")) {
      const { assertPreflight, assertTaskScope, readTaskManifest } =
        await import("./development-task.mjs");
      const manifestPath = ".lantern-dev/task.json";
      const manifest = readTaskManifest(repositoryRoot, manifestPath);
      const scope = assertTaskScope(repositoryRoot, manifest);
      const options = shared.parseReviewOptions(args);
      const range = resolveRange(repositoryRoot, options.from, options.to);
      if (range.base !== scope.range.base || range.head !== scope.range.head)
        throw new Error("Review range differs from the declared task range");
      if (!args.includes("--preview")) {
        if (manifest.reviewLane !== "native")
          throw new Error(
            "Task chose primary Luna review; use dev:task review instead of paying for an additional native review",
          );
        assertPreflight(
          repositoryRoot,
          manifestPath,
          ".lantern-dev/task-preflight.json",
        );
      }
    }
    await shared.main(args, reviewDependencies());
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Task review preflight failed"}\n`,
    );
    process.exitCode = 1;
  }
}
