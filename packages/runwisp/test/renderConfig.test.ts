import { describe, expect, it } from "vitest";
import type { EveFleetAgent } from "@lantern/contracts";
import { eveFleetAgentFixture } from "../../contracts/test/eve-fleet-fixtures.js";
import {
  renderEveFleetConfig,
  validateEveFleetAgents,
} from "../src/renderConfig.js";

function agent(
  overrides: Partial<EveFleetAgent> & Pick<EveFleetAgent, "key" | "port">,
): EveFleetAgent {
  return eveFleetAgentFixture(overrides);
}

const paths = {
  startWorkerScript: "/opt/lantern/current/scripts/start-eve-worker",
  fleetEnvFile: "/etc/lantern/eve-fleet.env",
  workerSecretsDir: "/etc/lantern/eve-workers",
};

describe("renderEveFleetConfig", () => {
  it("sorts services by key and omits disabled workers", () => {
    const rendered = renderEveFleetConfig(
      [
        agent({ key: "researcher", port: 20201 }),
        agent({ key: "director", port: 20200 }),
        agent({ key: "lifecycle-manager", port: 20207, enabled: false }),
      ],
      paths,
    );
    expect(rendered.workersToml.indexOf("eve-director")).toBeLessThan(
      rendered.workersToml.indexOf("eve-researcher"),
    );
    expect(rendered.workersToml).not.toContain("eve-lifecycle-manager");
    expect(rendered.workersToml).not.toContain("sk-");
    expect(rendered.workersToml).toContain(
      'run = "exec /opt/lantern/current/scripts/start-eve-worker director 20200"',
    );
    expect(rendered.workersToml).toContain(
      'secrets_file = "/etc/lantern/eve-workers/director.env"',
    );
    const hosts = JSON.parse(rendered.agentHostsJson) as Record<string, string>;
    expect(hosts).toEqual({
      director: "http://127.0.0.1:20200",
      researcher: "http://127.0.0.1:20201",
    });
  });

  it("rejects duplicate ports before rendering", () => {
    expect(() =>
      renderEveFleetConfig(
        [
          agent({ key: "director", port: 20200 }),
          agent({ key: "researcher", port: 20200 }),
        ],
        paths,
      ),
    ).toThrow(/Duplicate port/);
  });

  it("is byte-stable for the same inputs", () => {
    const input = [
      agent({ key: "b-role", port: 4102 }),
      agent({ key: "a-role", port: 4101 }),
    ];
    const first = renderEveFleetConfig(input, paths);
    const second = renderEveFleetConfig(input, paths);
    expect(first.workersToml).toBe(second.workersToml);
    expect(first.endpointsJson).toBe(second.endpointsJson);
    expect(first.agentHostsJson).toBe(second.agentHostsJson);
  });
});

describe("validateEveFleetAgents", () => {
  it("reports relative worker paths", () => {
    const errors = validateEveFleetAgents([
      agent({ key: "director", port: 20200, workerPath: "relative/path" }),
    ]);
    expect(errors.some((error) => error.includes("absolute"))).toBe(true);
  });
});
