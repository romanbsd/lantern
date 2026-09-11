import { describe, expect, it } from "vitest";
import { deriveIdempotentEvidenceId } from "../src/evidence-store.js";

describe("deriveIdempotentEvidenceId", () => {
  it("is stable within an operation and distinct across operations", () => {
    const applicationId = "11111111-1111-4111-8111-111111111111";
    const key = "22222222-2222-4222-8222-222222222222";

    const lifecycle = deriveIdempotentEvidenceId(
      applicationId,
      "lifecycle:audience_dry_run",
      key,
    );
    expect(
      deriveIdempotentEvidenceId(
        applicationId,
        "lifecycle:audience_dry_run",
        key,
      ),
    ).toBe(lifecycle);
    expect(
      deriveIdempotentEvidenceId(
        applicationId,
        "engineering:delivery_gate",
        key,
      ),
    ).not.toBe(lifecycle);
  });
});
