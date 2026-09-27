import { describe, expect, it } from "vitest";
import { assignmentDigest } from "@lantern/core";
import {
  GROWTHBOOK_WRITE_MAX_BODY_BYTES,
  GrowthBookExperimentActionError,
  GrowthBookExperimentActions,
  parseGrowthBookWriteCredential,
  readGrowthBookSnapshot,
} from "../src/growthbook-experiment-actions.js";

const credential = {
  apiKey: "secret-key-value",
  baseUrl: "https://api.growthbook.io",
};

function client(fetchImplementation: typeof fetch) {
  return new GrowthBookExperimentActions(
    parseGrowthBookWriteCredential(JSON.stringify(credential)),
    ["api.growthbook.io"],
    1_000,
    fetchImplementation,
  );
}

describe("GrowthBook experiment action adapter", () => {
  it("uses the same assignment digest for an absent feature as the proposal service", async () => {
    const snapshot = await readGrowthBookSnapshot(
      client(async () => new Response("missing", { status: 404 })),
      {
        applicationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        connectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        environmentId: "production",
        featureId: "checkout",
        projectId: "prj_1",
      },
    );
    expect(snapshot.identity.assignmentConfigurationSha256).toBe(
      assignmentDigest({
        experimentId: null,
        featureId: "checkout",
        phase: null,
        status: "absent",
        variations: snapshot.variations,
      }),
    );
  });
  it("posts the pinned create, phase, stop, and revert paths", async () => {
    const calls: Array<{
      body: unknown;
      method: string;
      url: string;
      auth: string;
    }> = [];
    const fetchImplementation: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({
        auth: String((init?.headers as Record<string, string>).authorization),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        method: String(init?.method),
        url,
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const actions = client(fetchImplementation);
    await actions.createExperiment({ trackingKey: "checkout_canary" });
    await actions.createFeature({ id: "checkout" });
    await actions.updatePhases("exp_1", [{ name: "next" }]);
    await actions.stopExperiment("exp_1", {
      reason: "guardrail",
      results: "lost",
    });
    await actions.revertFeature("checkout", {
      comment: "restore",
      revision: 3,
    });
    expect(
      calls.map((call) => `${call.method} ${new URL(call.url).pathname}`),
    ).toEqual([
      "POST /api/v1/experiments",
      "POST /api/v2/features",
      "POST /api/v1/experiments/exp_1",
      "POST /api/v1/experiments/exp_1/stop",
      "POST /api/v2/features/checkout/revert",
    ]);
    expect(calls[0]?.body).toEqual({ trackingKey: "checkout_canary" });
    expect(calls[1]?.body).toEqual({ id: "checkout" });
    expect(calls[2]?.body).toEqual({ phases: [{ name: "next" }] });
    expect(calls[3]?.body).toEqual({ reason: "guardrail", results: "lost" });
    expect(calls[4]?.body).toEqual({ comment: "restore", revision: 3 });
    expect(calls.every((call) => call.auth === "Bearer secret-key-value")).toBe(
      true,
    );
    expect(JSON.stringify(calls)).not.toContain("secret-key-value-logged");
  });

  it("rejects a host outside the allowlist and a measurement-shaped secret", async () => {
    const actions = new GrowthBookExperimentActions(
      parseGrowthBookWriteCredential(JSON.stringify(credential)),
      ["api.growthbook.io"],
      1_000,
      async () => new Response("{}", { status: 200 }),
    );
    await expect(actions.readFeature("checkout")).resolves.toEqual({});
    const foreign = new GrowthBookExperimentActions(
      { apiKey: "secret-key-value", baseUrl: "https://evil.example" },
      ["api.growthbook.io"],
      1_000,
      async () => new Response("{}", { status: 200 }),
    );
    await expect(foreign.readFeature("checkout")).rejects.toMatchObject({
      code: "host_rejected",
      phase: "before_dispatch",
    });
    expect(() =>
      parseGrowthBookWriteCredential(
        JSON.stringify({ ...credential, metricMappings: { purchase: "met" } }),
      ),
    ).toThrow(GrowthBookExperimentActionError);
  });

  it("preserves a self-hosted base path and refuses an already-aborted call", async () => {
    const seen: string[] = [];
    const actions = new GrowthBookExperimentActions(
      { ...credential, baseUrl: "https://api.growthbook.io/prefix" },
      ["api.growthbook.io"],
      1_000,
      async (input, init) => {
        seen.push(String(input));
        if (init?.signal?.aborted)
          throw new DOMException("Aborted", "AbortError");
        return json({ feature: {} });
      },
    );
    await actions.readFeature("checkout");
    expect(seen).toEqual([
      "https://api.growthbook.io/prefix/api/v2/features/checkout",
    ]);
    const controller = new AbortController();
    controller.abort();
    await expect(
      actions.readFeature("checkout", controller.signal),
    ).rejects.toMatchObject({
      code: "outage",
      phase: "before_dispatch",
    });
  });

  it("classifies provider statuses and oversized bodies", async () => {
    const statuses = [401, 403, 404, 409, 429, 500];
    for (const status of statuses) {
      const actions = client(async () => new Response("nope", { status }));
      await expect(
        actions.stopExperiment("exp_1", { reason: "x", results: "dnf" }),
      ).rejects.toBeInstanceOf(GrowthBookExperimentActionError);
    }
    const oversized = client(async () => {
      return new Response("x".repeat(GROWTHBOOK_WRITE_MAX_BODY_BYTES + 1), {
        status: 200,
      });
    });
    await expect(oversized.readExperiment("exp_1")).rejects.toMatchObject({
      code: "malformed",
    });
  });

  it("refuses redirects instead of following them", async () => {
    const actions = client(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/" },
        }),
    );
    await expect(actions.readFeature("checkout")).rejects.toMatchObject({
      code: "host_rejected",
      phase: "before_dispatch",
    });
  });

  it("reads served variation values from the feature rule", async () => {
    const fetchImplementation: typeof fetch = async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/revisions")) {
        return json({ revisions: [{ version: 2 }, { version: 4 }] });
      }
      if (path.includes("/experiments/")) {
        return json({
          experiment: {
            hashAttribute: "id",
            hashVersion: 2,
            project: "prj_1",
            phases: [
              {
                coverage: 1,
                dateEnded: null,
                dateStarted: "2026-09-01T00:00:00.000Z",
                name: "main",
                targetingCondition: "{}",
                trafficSplit: [
                  { variationId: "var_control", weight: 0.5 },
                  { variationId: "var_treatment", weight: 0.5 },
                ],
              },
            ],
            status: "draft",
            variations: [
              { id: "var_control", key: "control", name: "Control" },
              { id: "var_treatment", key: "treatment", name: "Treatment" },
            ],
          },
        });
      }
      return json({
        feature: {
          environments: { production: { enabled: false } },
          id: "checkout",
          project: "prj_1",
          revision: 4,
          rules: [
            {
              environments: ["production"],
              experimentId: "exp_1",
              type: "experiment-ref",
              variations: [
                { value: "off", variationId: "var_control" },
                { value: "on", variationId: "var_treatment" },
              ],
            },
          ],
          valueType: "string",
        },
      });
    };
    const snapshot = await readGrowthBookSnapshot(client(fetchImplementation), {
      applicationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      connectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      environmentId: "production",
      featureId: "checkout",
      projectId: "prj_1",
    });
    expect(snapshot.variations.map((item) => item.value)).toEqual([
      "off",
      "on",
    ]);
    expect(snapshot.rollbackRevisions).toEqual([2]);
    expect(snapshot.environmentEnabled).toBe(false);
    expect(snapshot.identity.experimentId).toBe("exp_1");
  });

  it("refuses a linked feature whose served values omit a variation", async () => {
    const actions = client(async (input) =>
      new URL(String(input)).pathname.includes("/experiments/")
        ? json({
            experiment: {
              project: "prj_1",
              status: "draft",
              hashAttribute: "id",
              hashVersion: 2,
              phases: [],
              variations: [
                { id: "control", key: "control", name: "Control" },
                { id: "treatment", key: "treatment", name: "Treatment" },
              ],
            },
          })
        : json({
            feature: {
              environments: { production: { enabled: false } },
              id: "checkout",
              project: "prj_1",
              revision: 1,
              rules: [
                {
                  type: "experiment-ref",
                  experimentId: "exp_1",
                  environments: ["production"],
                  variations: [{ variationId: "control", value: "off" }],
                },
              ],
              valueType: "string",
            },
          }),
    );
    await expect(
      readGrowthBookSnapshot(actions, {
        applicationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        connectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        environmentId: "production",
        featureId: "checkout",
        projectId: "prj_1",
      }),
    ).rejects.toMatchObject({ code: "malformed", phase: "before_dispatch" });
  });

  it("refuses inline and ambiguous experiment rules before treating a feature as manageable", async () => {
    for (const rules of [
      [{ type: "experiment", condition: "{}", value: [] }],
      [
        { type: "experiment-ref", experimentId: "exp_1" },
        { type: "experiment-ref", experimentId: "exp_2" },
      ],
    ]) {
      const actions = client(async () =>
        json({
          feature: {
            environments: { production: { enabled: false } },
            id: "checkout",
            project: "prj_1",
            revision: 1,
            rules,
            valueType: "string",
          },
        }),
      );
      await expect(
        readGrowthBookSnapshot(actions, {
          applicationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          connectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          environmentId: "production",
          featureId: "checkout",
          projectId: "prj_1",
        }),
      ).rejects.toMatchObject({
        code: "unsupported",
        phase: "before_dispatch",
      });
    }
  });
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}
