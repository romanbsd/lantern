import { describe, expect, it } from "vitest";
import type {
  Asset,
  IdempotencyKey,
  Publication,
  PublishRequest,
} from "@lantern/contracts";
import {
  PublicationCoordinator,
  PublicationPolicyError,
  type PublicationRepository,
  type Publisher,
  type PublishProviderResult,
} from "../src/index.js";

const applicationId =
  "11111111-1111-4111-8111-111111111111" as PublishRequest["applicationId"];
const assetId =
  "22222222-2222-4222-8222-222222222222" as PublishRequest["assetId"];
const approvalId =
  "33333333-3333-4333-8333-333333333333" as PublishRequest["approvalId"];
const request: PublishRequest = {
  applicationId,
  assetId,
  approvalId,
  idempotencyKey: "publish-spore-00000001" as IdempotencyKey,
};
const asset: Asset = {
  id: assetId,
  applicationId,
  experimentId: "44444444-4444-4444-8444-444444444444" as Asset["experimentId"],
  status: "approved",
  channel: "learn",
  format: "article",
  title: "Private tracking",
  content: "Content",
  callToAction: "Try Spore",
  risk: "low",
  contentSha256: "0".repeat(64),
  createdAt: "2026-08-31T00:00:00.000Z",
  updatedAt: "2026-08-31T00:00:00.000Z",
};
const result: PublishProviderResult = {
  provider: "payload",
  providerPublicationId: "page-1",
  canonicalUrl: "https://spore.example.com/learn/private-tracking",
  publishedAt: "2026-08-31T01:00:00.000Z",
};

function publication(): Publication {
  return {
    id: "55555555-5555-4555-8555-555555555555" as Publication["id"],
    ...request,
    ...result,
  };
}

describe("PublicationCoordinator", () => {
  it("publishes an approved asset and records the provider result", async () => {
    const calls: string[] = [];
    const repository: PublicationRepository = {
      claim: async () => ({ status: "claimed", asset }),
      complete: async (_request, providerResult) => {
        calls.push(`complete:${providerResult.providerPublicationId}`);
        return publication();
      },
      fail: async () => undefined,
    };
    const publisher: Publisher = {
      publish: async (_asset, key) => {
        calls.push(`publish:${key}`);
        return result;
      },
    };

    await expect(
      new PublicationCoordinator(repository, publisher).publish(request),
    ).resolves.toEqual(publication());
    expect(calls).toEqual([
      "publish:publish-spore-00000001",
      "complete:page-1",
    ]);
  });

  it("returns a completed idempotent claim without calling the provider again", async () => {
    let providerCalls = 0;
    const repository: PublicationRepository = {
      claim: async () => ({ status: "completed", publication: publication() }),
      complete: async () => publication(),
      fail: async () => undefined,
    };
    const publisher: Publisher = {
      publish: async () => {
        providerCalls += 1;
        return result;
      },
    };
    await new PublicationCoordinator(repository, publisher).publish(request);
    expect(providerCalls).toBe(0);
  });

  it("fails closed for unapproved and high-risk assets", async () => {
    const publisher: Publisher = { publish: async () => result };
    for (const unsafe of [
      { ...asset, status: "pending_approval" as const },
      { ...asset, risk: "high" as const },
    ]) {
      const repository: PublicationRepository = {
        claim: async () => ({ status: "claimed", asset: unsafe }),
        complete: async () => publication(),
        fail: async () => undefined,
      };
      await expect(
        new PublicationCoordinator(repository, publisher).publish(request),
      ).rejects.toBeInstanceOf(PublicationPolicyError);
    }
  });

  it("rejects a repository claim for a different application or asset", async () => {
    const publisher: Publisher = { publish: async () => result };
    const repository: PublicationRepository = {
      claim: async () => ({
        status: "claimed",
        asset: {
          ...asset,
          applicationId:
            "99999999-9999-4999-8999-999999999999" as Asset["applicationId"],
        },
      }),
      complete: async () => publication(),
      fail: async () => undefined,
    };
    await expect(
      new PublicationCoordinator(repository, publisher).publish(request),
    ).rejects.toThrow(/does not belong/);
  });

  it("records provider failure before rethrowing", async () => {
    const failures: string[] = [];
    const repository: PublicationRepository = {
      claim: async () => ({ status: "retry", asset }),
      complete: async () => publication(),
      fail: async (_request, code) => {
        failures.push(code);
      },
    };
    const publisher: Publisher = {
      publish: async () => {
        throw new TypeError("network down");
      },
    };
    await expect(
      new PublicationCoordinator(repository, publisher).publish(request),
    ).rejects.toThrow("network down");
    expect(failures).toEqual(["TypeError"]);
  });

  it("records a stable code for non-Error provider failures", async () => {
    const failures: string[] = [];
    const repository: PublicationRepository = {
      claim: async () => ({ status: "claimed", asset }),
      complete: async () => publication(),
      fail: async (_request, code) => {
        failures.push(code);
      },
    };
    const publisher: Publisher = {
      // Deliberately exercise the production fallback for hostile providers
      // that reject with a non-Error value.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      publish: async () => Promise.reject("provider failed"),
    };
    await expect(
      new PublicationCoordinator(repository, publisher).publish(request),
    ).rejects.toBe("provider failed");
    expect(failures).toEqual(["UnknownPublishError"]);
  });

  it("preserves provider and failure-recording errors", async () => {
    const repository: PublicationRepository = {
      claim: async () => ({ status: "claimed", asset }),
      complete: async () => publication(),
      fail: async () => {
        throw new Error("database unavailable");
      },
    };
    const publisher: Publisher = {
      publish: async () => {
        throw new Error("provider unavailable");
      },
    };
    const failure = await new PublicationCoordinator(repository, publisher)
      .publish(request)
      .catch((error: unknown) =>
        error instanceof AggregateError ? error : null,
      );
    expect(failure).toBeInstanceOf(AggregateError);
    const errors = (
      failure instanceof AggregateError ? failure.errors : []
    ) as readonly unknown[];
    expect(errors.map((error) => (error as Error).message)).toEqual([
      "provider unavailable",
      "database unavailable",
    ]);
  });
});
