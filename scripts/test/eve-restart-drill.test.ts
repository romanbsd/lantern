import { describe, expect, it } from "vitest";
import { assertRestartEvidence } from "../eve-restart-drill.mjs";

describe("restart proof does not manufacture acceptance", () => {
  const valid = {
    applicationId: "fixture-app",
    sessionId: "original-session",
    effects: [{ applicationId: "fixture-app", sessionId: "original-session" }],
    events: [
      {
        type: "message.completed",
        data: { message: "Lantern restart fixture completed" },
      },
      { type: "session.completed" },
    ],
  };
  it("accepts exactly one original-session effect and completion", () => {
    expect(() => assertRestartEvidence(valid)).not.toThrow();
  });
  it("accepts a completed message with a session ready for its next turn", () => {
    expect(() =>
      assertRestartEvidence({
        ...valid,
        events: [valid.events[0], { type: "session.waiting" }],
      }),
    ).not.toThrow();
  });
  it.each([
    { effects: [] },
    { applicationId: "" },
    {
      effects: [
        { applicationId: "another-app", sessionId: "original-session" },
      ],
    },
    { effects: [...valid.effects, ...valid.effects] },
    { effects: [{ sessionId: "another-session" }] },
    { sessionId: "" },
    { events: [{ type: "session.waiting" }] },
    { events: [{ type: "session.completed" }] },
    {
      events: [
        { type: "message.completed", data: { message: "different output" } },
        { type: "session.completed" },
      ],
    },
    { events: [{ type: "session.completed" }, { type: "session.failed" }] },
  ])("refuses missing, repeated, foreign or incomplete proof %#", (change) => {
    expect(() => assertRestartEvidence({ ...valid, ...change })).toThrow();
  });
});
