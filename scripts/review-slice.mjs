// Shared implementation lives in the versioned opencodereview skill package.
import { reviewDependencies } from "./opencodereview-skill.mjs";
import { repositoryRoot, isMain } from "./development-lib.mjs";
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
if (isMain(import.meta.url))
  await shared.main(process.argv.slice(2), reviewDependencies());
