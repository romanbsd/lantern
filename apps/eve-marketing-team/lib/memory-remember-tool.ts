import { defineTool } from "eve/tools";
import {
  RememberBodySchema,
  lanternInternalUrl,
  rememberFollowUpMemory,
  type RememberBody,
} from "@lantern/agent-runtime";

export default defineTool({
  description:
    "Store a durable, scoped Lantern memory for this application. Cite the returned ID. Skip transients, secrets, and raw personal data.",
  inputSchema: RememberBodySchema,
  async execute(input: RememberBody, ctx) {
    return rememberFollowUpMemory({
      lanternUrl: lanternInternalUrl(),
      sessionId: ctx.session.id,
      ...input,
    });
  },
});
