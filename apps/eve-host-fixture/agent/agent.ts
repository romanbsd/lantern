import { defineAgent, type DefinedAgent } from "eve";
import { mockModel } from "eve/evals";

const agent: DefinedAgent = defineAgent({
  modelContextWindowTokens: 32_000,
  model: mockModel(
    ({ lastUserMessage, userMessageCount }) =>
      `Lantern fixture turn ${String(userMessageCount)}: ${lastUserMessage ?? ""}`,
  ),
});

export default agent;
