import { defineTool } from "eve/tools";
import {
  RecallBodySchema,
  lanternInternalUrl,
  recallFollowUpMemory,
  type RecallBody,
} from "@lantern/agent-runtime";

export default defineTool({
  description:
    "Recall scoped Lantern memory for this run. Walk neighbors with fromIds from IDs this tool already returned. Cite only returned IDs.",
  inputSchema: RecallBodySchema,
  async execute(input: RecallBody, ctx) {
    if (!input.text && (input.fromIds?.length ?? 0) === 0) {
      throw new Error("memory_recall requires text or fromIds");
    }
    return recallFollowUpMemory({
      lanternUrl: lanternInternalUrl(),
      sessionId: ctx.session.id,
      ...input,
    });
  },
});
