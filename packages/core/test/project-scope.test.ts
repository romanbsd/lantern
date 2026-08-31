import { describe, expect, it } from "vitest";
import type { ProjectContext, ProjectId } from "@lantern/contracts";
import {
  assertProjectScope,
  projectScopedKey,
  ProjectScopeError,
} from "../src/index.js";

const sporeProjectId = "11111111-1111-4111-8111-111111111111" as ProjectId;
const mycologistProjectId = "22222222-2222-4222-8222-222222222222" as ProjectId;
const context: ProjectContext = {
  projectId: sporeProjectId,
  actorType: "operator",
  actorId: "operator@example.test",
  requestId: "33333333-3333-4333-8333-333333333333",
};

describe("project scope", () => {
  it("accepts any number of records from the active project", () => {
    expect(() =>
      assertProjectScope(
        context,
        { projectId: sporeProjectId },
        { projectId: sporeProjectId },
      ),
    ).not.toThrow();
  });

  it("rejects a record from another project and identifies both projects", () => {
    expect(() =>
      assertProjectScope(context, { projectId: mycologistProjectId }),
    ).toThrowError(ProjectScopeError);
    try {
      assertProjectScope(context, { projectId: mycologistProjectId });
    } catch (error) {
      expect(error).toMatchObject({
        expectedProjectId: sporeProjectId,
        actualProjectId: mycologistProjectId,
      });
    }
  });

  it("qualifies idempotency-like keys by project", () => {
    expect(projectScopedKey(sporeProjectId, "publish:asset-1")).toBe(
      `${sporeProjectId}:publish:asset-1`,
    );
    expect(projectScopedKey(mycologistProjectId, "publish:asset-1")).not.toBe(
      projectScopedKey(sporeProjectId, "publish:asset-1"),
    );
  });
});
