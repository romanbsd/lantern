import { describe, expect, it } from "vitest";
import {
  CustomerExecutionPolicyDeniedError,
  CustomerRunNotDispatchableError,
  WorkspaceSpendingAdmissionError,
} from "@lantern/db";
import {
  agentExecutionFailureCode,
  EveTurnFailedError,
  isNonRetryableAgentError,
} from "../src/execution-error.js";

describe("deterministic customer admission refusals", () => {
  it("exposes only the typed Eve failure code and does not retry the failed turn", () => {
    const error = new EveTurnFailedError("run-1", "provider_quota_exhausted");
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect(agentExecutionFailureCode(error)).toBe("provider_quota_exhausted");
    expect(agentExecutionFailureCode({ code: "untrusted_provider_text" })).toBe(
      "agent_execution_failed",
    );
  });
  it("does not retry revoked authority or terminal run dispatch", () => {
    expect(
      isNonRetryableAgentError(
        new CustomerExecutionPolicyDeniedError("authority_revoked"),
      ),
    ).toBe(true);
    expect(
      isNonRetryableAgentError(
        new CustomerRunNotDispatchableError("cancelled"),
      ),
    ).toBe(true);
    expect(isNonRetryableAgentError(new Error("temporary queue failure"))).toBe(
      false,
    );
    expect(
      isNonRetryableAgentError({ name: "CustomerExecutionPolicyDeniedError" }),
    ).toBe(false);
  });
  it("does not retry a canonical budget refusal", () => {
    expect(
      isNonRetryableAgentError(
        new WorkspaceSpendingAdmissionError({
          version: 1,
          companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          applicationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          managed: true,
          period: "2026-10",
          controlRevision: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          monthlyLimitMicros: "100",
          committedMicros: "101",
          allowed: false,
          reason: "limit_exceeded",
        }),
      ),
    ).toBe(true);
  });
});
