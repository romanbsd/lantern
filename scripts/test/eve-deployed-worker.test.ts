import { expect, it } from "vitest";
import {
  assertDeployedWorkerRecovery,
  deployedFixtureResult,
} from "../eve-deployed-worker.mjs";
import { assertRestartEvidence } from "../eve-restart-drill.mjs";

function proof() {
  return {
    run: {
      id: "run",
      applicationId: "app",
      capability: "marketing.strategy",
      status: "completed",
      output: deployedFixtureResult,
    },
    binding: {
      runId: "run",
      applicationId: "app",
      sessionId: "session",
      status: "completed",
      output: deployedFixtureResult,
      usage: { inputTokens: 10, outputTokens: 4 },
    },
    reservations: [
      { status: "settled", agent_run_id: "run", actual_cost_micros: "14" },
    ],
    results: [{ payload: deployedFixtureResult }],
    audits: [
      { event_type: "run.completed", application_id: "app", run_id: "run" },
    ],
    progress: [
      {
        payload: {
          stage: "model_completed",
          responseId: "eve:session:turn",
          materializedObservations: 0,
          proposedActions: 0,
        },
      },
    ],
    sessionId: "session",
  };
}

it("requires normal capability, normalized consumed result, one settlement and scoped audit", () => {
  expect(() => {
    assertDeployedWorkerRecovery(proof());
  }).not.toThrow();
  for (const mutation of [
    { run: { ...proof().run, capability: "marketing.fixture" } },
    { run: { ...proof().run, output: "raw string" } },
    { binding: { ...proof().binding, applicationId: "foreign" } },
    { results: [] },
    { progress: [] },
    { progress: [{ payload: { stage: "model_completed" } }] },
    { audits: [] },
    { reservations: [{ ...proof().reservations[0], status: "reserved" }] },
    { reservations: [{ ...proof().reservations[0], actual_cost_micros: "0" }] },
    { reservations: [...proof().reservations, ...proof().reservations] },
  ])
    expect(() => {
      assertDeployedWorkerRecovery({ ...proof(), ...mutation });
    }).toThrow("Deployed worker recovery evidence incomplete");
});

it("requires independently expected structured result instead of a successful raw message", () => {
  const evidence = {
    applicationId: "app",
    sessionId: "session",
    effects: [{ applicationId: "app", sessionId: "session" }],
    events: [
      { type: "session.waiting" },
      { type: "result.completed", data: { result: deployedFixtureResult } },
    ],
    expectedResult: deployedFixtureResult,
  };
  expect(() => {
    assertRestartEvidence(evidence);
  }).not.toThrow();
  expect(() => {
    assertRestartEvidence({
      ...evidence,
      expectedResult: { ...deployedFixtureResult, summary: "foreign" },
    });
  }).toThrow();
  expect(() => {
    assertRestartEvidence({
      ...evidence,
      events: [
        { type: "session.waiting" },
        {
          type: "message.completed",
          data: { message: "Lantern restart fixture completed" },
        },
      ],
    });
  }).toThrow();
});
