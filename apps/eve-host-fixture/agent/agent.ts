import { defineAgent, type DefinedAgent } from "eve";
import { mockModel } from "eve/evals";
import { waitForFixtureRelease } from "./restart-state.js";

const agent: DefinedAgent = defineAgent({
  ...(process.env.LANTERN_EVE_FIXTURE_WORLD === "postgres"
    ? { experimental: { workflow: { world: "@workflow/world-postgres" } } }
    : process.env.LANTERN_EVE_FIXTURE_WORLD === "role-postgres"
      ? { experimental: { workflow: { world: "@lantern/eve-world" } } }
      : {}),
  modelContextWindowTokens: 32_000,
  model: mockModel(
    async ({ lastUserMessage, userMessageCount, toolResults }) => {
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
