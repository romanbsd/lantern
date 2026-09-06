import { describe, expect, it } from "vitest";
import {
  EveFleetAgentPatchSchema,
  eveFleetEndpoint,
  eveFleetHealthUrl,
  eveFleetPatchIsRuntimeAffecting,
  eveFleetServiceName,
} from "../src/eve-fleet.js";

describe("eve fleet contract helpers", () => {
  it("derives service names and loopback URLs", () => {
    expect(eveFleetServiceName("director")).toBe("eve-director");
    expect(eveFleetEndpoint(20_200)).toBe("http://127.0.0.1:20200");
    expect(eveFleetHealthUrl(20_200)).toBe(
      "http://127.0.0.1:20200/eve/v1/health",
    );
  });

  it("detects runtime-affecting patches", () => {
    expect(
      eveFleetPatchIsRuntimeAffecting(
        EveFleetAgentPatchSchema.parse({ name: "Director" }),
      ),
    ).toBe(false);
    expect(
      eveFleetPatchIsRuntimeAffecting(
        EveFleetAgentPatchSchema.parse({ port: 20_201 }),
      ),
    ).toBe(true);
  });
});
