// Shared implementation lives in the versioned opencodereview skill package.
import { reviewDependencies } from "./opencodereview-skill.mjs";
import { repositoryRoot, isMain } from "./development-lib.mjs";
import * as shared from "../skills/opencodereview/scripts/development-review-groups.mjs";
export {
  literalExclude,
  expectedGroupItems,
  combineReviewGroups,
} from "../skills/opencodereview/scripts/development-review-groups.mjs";
export function readGroupArtifact(root, path) {
  reviewDependencies(root);
  return shared.readGroupArtifact(root, path);
}
export function groupReviewEvidence(root, ...args) {
  reviewDependencies(root);
  return shared.groupReviewEvidence(root, ...args);
}
/**
 * @param {Parameters<typeof shared.reviewGroupStep>[0]} options
 * @param {Omit<import("./opencodereview-skill.mjs").LanternReviewDependencies, "root">} dependencies
 */
export function reviewGroupStep(options, dependencies = {}) {
  const root = options.repo ?? repositoryRoot;
  return shared.reviewGroupStep(
    { ...options, repo: root },
    reviewDependencies(root, dependencies),
  );
}
if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const repoIndex = args.indexOf("--repo");
  const root = repoIndex >= 0 ? args[repoIndex + 1] : repositoryRoot;
  await shared.main(
    [...args, ...(repoIndex < 0 ? ["--repo", root] : [])],
    reviewDependencies(root),
  );
}
