import { defineTool } from "eve/tools";
import { checkpointFixtureEffect } from "../restart-state.js";

export default defineTool({
  description: "Record one disposable restart-drill side effect. Fixture only.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async execute(_input, ctx) {
    return checkpointFixtureEffect(ctx.session.id);
  },
});
