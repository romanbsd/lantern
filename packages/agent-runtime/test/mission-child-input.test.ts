import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseMissionChildInput } from "../src/mission-child-input.js";

const schema = z.object({ connectionId: z.uuid() }).strict();
const connectionId = "11111111-1111-4111-8111-111111111111";
const missionId = "44444444-4444-4444-8444-444444444444";

describe("strict mission child input boundary", () => {
  it("accepts direct and mission-wrapped calls without forwarding orchestration fields", () => {
    expect(parseMissionChildInput(schema, { connectionId })).toEqual({
      connectionId,
    });
    const raw = { connectionId, missionId, cycle: 0 };
    expect(parseMissionChildInput(schema, raw)).toEqual({ connectionId });
    expect(raw).toEqual({ connectionId, missionId, cycle: 0 });
  });
  it("does not loosen payload validation or accept malformed partial metadata", () => {
    for (const raw of [
      null,
      [],
      { connectionId, missionId },
      { connectionId, cycle: 0 },
      { connectionId, missionId, cycle: -1 },
      { connectionId, missionId, cycle: 0.5 },
      { connectionId, missionId: "foreign", cycle: 0 },
      { connectionId, missionId, cycle: 0, unauthorized: true },
      { connectionId: "invalid", missionId, cycle: 0 },
    ])
      expect(() => parseMissionChildInput(schema, raw)).toThrow();
  });
});
