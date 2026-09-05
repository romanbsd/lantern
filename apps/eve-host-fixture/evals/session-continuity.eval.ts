import { defineEval } from "eve/evals";
import { equals, includes } from "eve/evals/expect";

export default defineEval({
  description: "The pinned Eve host completes and resumes one fixed session.",
  async test(t) {
    const first = await t.send("first request");
    first.messageIncludes("turn 1");
    const second = await t.send("second request");
    await t.require(second.sessionId, equals(first.sessionId));
    t.check(second.message, includes("turn 2"));
    t.succeeded();
  },
});
