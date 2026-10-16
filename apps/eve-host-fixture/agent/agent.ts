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

function isCheckpointRequest(message: string | null): boolean {
  if (!message) return false;
  try {
    const value: unknown = JSON.parse(message);
    return (
      typeof value === "object" &&
      value !== null &&
      "task" in value &&
      typeof value.task === "object" &&
      value.task !== null &&
      "fixtureCheckpoint" in value.task &&
      value.task.fixtureCheckpoint === true
    );
  } catch {
    return false;
  }
}
const agent: DefinedAgent = defineAgent({
  ...(workflowWorld
    ? { experimental: { workflow: { world: workflowWorld } } }
    : {}),
  modelContextWindowTokens: 32_000,
  model: mockModel(
    async ({
      lastUserMessage,
      userMessageCount,
      userMessages,
      toolResults,
    }) => {
      if (
        process.env.LANTERN_EVE_FIXTURE_STRUCTURED_RESULT === "1" &&
        isCheckpointRequest(lastUserMessage) &&
        userMessages.filter(isCheckpointRequest).length === 1
      ) {
        // Client-context scaffolding is also user-role input in Eve's mock.
        // Recognize the one logical fixture task, not a raw message count.
        // Tool-result rounds retain that task; later authored input replaces it.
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
