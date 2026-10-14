// Synthetic implementation of a granted read tool, not a Mnemon certificate.
// Only the owned fixture host loads this; the deployed worker's grants are intact.
import { defineTool } from "eve/tools";
import { checkpointFixtureEffect } from "../restart-state.js";
export default defineTool({
  description:
    "Record a scoped disposable fixture checkpoint. No external service.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async execute(_input, ctx) {
    return checkpointFixtureEffect(ctx.session.id);
  },
});
