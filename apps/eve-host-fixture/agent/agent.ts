import { defineAgent, type DefinedAgent } from "eve";
import { mockModel } from "eve/evals";
import { waitForFixtureRelease } from "./restart-state.js";

const fixtureWorlds: Record<string, string> = {
  postgres: "@workflow/world-postgres",
  "role-postgres": "@lantern/eve-world",
};
const fixtureWorldName = process.env.LANTERN_EVE_FIXTURE_WORLD ?? "";
const workflowWorld = Object.hasOwn(fixtureWorlds, fixtureWorldName)
  ? fixtureWorlds[fixtureWorldName]
  : undefined;

const agent: DefinedAgent = defineAgent({
  ...(workflowWorld
    ? { experimental: { workflow: { world: workflowWorld } } }
    : {}),
  modelContextWindowTokens: 32_000,
  model: mockModel(
    async ({ lastUserMessage, userMessageCount, toolResults }) => {
      if (
        process.env.LANTERN_EVE_FIXTURE_STRUCTURED_RESULT === "1" &&
        userMessageCount === 1
      ) {
        if (toolResults.length === 0)
          return { toolCalls: [{ name: "memory_recall", input: {} }] };
        // Ignore the legacy text: only eve__reply supplies structured output.
        // The harness independently refuses missing/foreign checkpoint effects.
        const summary = await waitForFixtureRelease();
        // Native structured-output protocol uses a framework reply tool,
        // not a JSON string in an assistant message.
        return {
          toolCalls: [
            {
              name: "eve__reply",
              input: {
                summary,
                artifacts: [],
                proposedActions: [],
                delegationCandidates: [],
                memoryCitations: [],
                memoryCandidates: [],
                lifecycleCandidates: {
                  observations: [],
                  opportunities: [],
                  hypotheses: [],
                },
                contentReviewCritique: null,
              },
            },
          ],
        };
      }
      if (lastUserMessage === "restart-checkpoint") {
        if (toolResults.length === 0)
          return { toolCalls: [{ name: "restart_checkpoint", input: {} }] };
        return waitForFixtureRelease();
      }
      return `Lantern fixture turn ${String(userMessageCount)}: ${lastUserMessage ?? ""}`;
    },
  ),
});

export default agent;
