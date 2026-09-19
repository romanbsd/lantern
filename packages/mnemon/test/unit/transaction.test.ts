import { describe, expect, it, vi } from "vitest";

import { MnemonDatabaseError } from "../../src/errors.js";
import { withTransaction } from "../../src/postgres/transaction.js";

describe("Mnemon PostgreSQL transactions", () => {
  it("wraps pool connection failures before a client exists", async () => {
    const failure = Object.assign(new Error("connection refused"), {
      code: "ECONNREFUSED",
    });
    const pool = { connect: vi.fn().mockRejectedValue(failure) };

    await expect(
      withTransaction(pool as never, async () => undefined),
    ).rejects.toMatchObject({
      name: "MnemonDatabaseError",
      code: "ECONNREFUSED",
      cause: failure,
    });
  });

  it("destroys a client whose commit fails", async () => {
    const commitFailure = Object.assign(new Error("commit failed"), {
      code: "08006",
    });
    const query = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(commitFailure)
      .mockResolvedValueOnce(undefined);
    const release = vi.fn();
    const pool = { connect: vi.fn().mockResolvedValue({ query, release }) };

    await expect(
      withTransaction(pool as never, async () => "result"),
    ).rejects.toBeInstanceOf(MnemonDatabaseError);
    expect(query.mock.calls.map((call) => String(call[0]))).toEqual([
      "BEGIN",
      "COMMIT",
      "ROLLBACK",
    ]);
    expect(release).toHaveBeenCalledWith(true);
  });
});
