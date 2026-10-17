import {
  graphReadiness,
  requireGraphReadiness,
  assertReviewGraphAvailable,
} from "./development-graph-readiness.mjs";
import { repositoryRoot } from "./development-lib.mjs";

import { useArtifactDirectory } from "../skills/opencodereview/scripts/review-lib.mjs";
/**
 * Lantern always validates graph readiness and review logs. Tests may inject
 * the probe transport, but cannot override its validation or assertGraph.
 * @param {string} root
 * @param {NonNullable<Parameters<typeof import("../skills/opencodereview/scripts/review-slice.mjs").reviewSlice>[1]>} dependencies
 */
export function reviewDependencies(root = repositoryRoot, dependencies = {}) {
  useArtifactDirectory(root, ".lantern-dev");
  return {
    ...dependencies,
    root,
    graphProbe: ({ root: target }) =>
      requireGraphReadiness(target, dependencies.graphProbe ?? graphReadiness),
    assertGraph: assertReviewGraphAvailable,
  };
}
