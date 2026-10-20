import type { Sql, TransactionSql } from "postgres";
import { describe, expect, it } from "vitest";
import {
  GitHubIssueReceiptStateError,
  PostgresGitHubIssueReceiptStore,
} from "../src/github-issue-receipt-store.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const actionId = "22222222-2222-4222-8222-222222222222";
const dispatchLeaseId = "33333333-3333-4333-8333-333333333333";
const bindingId = "44444444-4444-4444-8444-444444444444";
const roadmapItemId = "55555555-5555-4555-8555-555555555555";
const requestSha256 = "a".repeat(64);
const contentSha256 = "b".repeat(64);
const storedOnlyRepositoryId = "9007199254740992";

const validEffect = {
  schemaVersion: "1.0.0" as const,
  applicationId,
  bindingId,
  roadmapItemId,
  repositoryIdentity: "github://installations/1/repositories/2",
  requestSha256,
  contentSha256,
  issueId: "12345",
  issueNumber: 12345,
};

function input() {
  return {
    applicationId,
    actionId,
    dispatchLeaseId,
    effect: validEffect,
  };
}

function controlledSql(responses: unknown[]) {
  const statements: string[] = [];
  let beginCount = 0;
  const run = async (strings: TemplateStringsArray): Promise<unknown[]> => {
    statements.push(strings.join("?"));
    return (responses.shift() ?? []) as unknown[];
  };
  const sql = run as unknown as Sql;
  const transaction = run as unknown as TransactionSql;
  sql.json = ((value: unknown) => value) as Sql["json"];
  transaction.savepoint = (async () =>
    undefined) as TransactionSql["savepoint"];
  sql.begin = (async (callback) => {
    beginCount += 1;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return callback(transaction);
  }) as Sql["begin"];
  return {
    sql,
    statements,
    beginCount: () => beginCount,
  };
}

function malformedStoredReceipt() {
  return {
    application_id: applicationId,
    action_id: actionId,
    dispatch_lease_id: dispatchLeaseId,
    request_sha256: requestSha256,
    effect: {
      ...validEffect,
      repositoryIdentity: `github://installations/${storedOnlyRepositoryId}/repositories/2`,
    },
    evidence_id: "66666666-6666-4666-8666-666666666666",
    recorded_at: new Date("2026-10-20T00:00:00.000Z"),
  };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the receipt operation to reject");
}

describe("PostgresGitHubIssueReceiptStore", () => {
  it("refuses non-plain inputs and accessors before opening a transaction or querying", async () => {
    class ReceiptInput {
      applicationId = applicationId;
      actionId = actionId;
      dispatchLeaseId = dispatchLeaseId;
      effect = validEffect;
    }

    let getterCalls = 0;
    const accessorInput = input();
    Object.defineProperty(accessorInput, "actionId", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return actionId;
      },
    });

    const invalidInputs: unknown[] = [
      null,
      undefined,
      [],
      42,
      "receipt",
      new ReceiptInput(),
      accessorInput,
    ];
    for (const invalidInput of invalidInputs) {
      const database = controlledSql([]);
      const store = new PostgresGitHubIssueReceiptStore(database.sql);
      const error = await rejectionOf(
        store.recordConfirmedEffect(
          invalidInput as Parameters<typeof store.recordConfirmedEffect>[0],
        ),
      );
      expect(error).toBeInstanceOf(GitHubIssueReceiptStateError);
      expect((error as Error).message).toBe("Receipt input is invalid");
      expect(database.beginCount()).toBe(0);
      expect(database.statements).toEqual([]);
    }
    expect(getterCalls).toBe(0);

    const database = controlledSql([]);
    const store = new PostgresGitHubIssueReceiptStore(database.sql);
    const error = await rejectionOf(
      store.recordConfirmedEffect({
        ...input(),
        unsupported: true,
      } as Parameters<typeof store.recordConfirmedEffect>[0]),
    );
    expect(error).toBeInstanceOf(GitHubIssueReceiptStateError);
    expect((error as Error).message).toBe(
      "Receipt input contains unsupported fields",
    );
    expect(database.beginCount()).toBe(0);
    expect(database.statements).toEqual([]);
  });

  it("maps an invalid stored effect to a static state error on get", async () => {
    const database = controlledSql([[malformedStoredReceipt()]]);
    const store = new PostgresGitHubIssueReceiptStore(database.sql);

    const error = await rejectionOf(store.get(applicationId, actionId));

    expect(error).toBeInstanceOf(GitHubIssueReceiptStateError);
    expect((error as Error).message).toBe("Stored confirmed effect is invalid");
    expect(error).not.toHaveProperty("cause");
    expect(String(error)).not.toContain(storedOnlyRepositoryId);
    expect(database.beginCount()).toBe(0);
    expect(database.statements).toHaveLength(1);
  });

  it("maps an invalid stored effect to a static state error on idempotent replay", async () => {
    const database = controlledSql([[], [malformedStoredReceipt()]]);
    const store = new PostgresGitHubIssueReceiptStore(database.sql);

    const error = await rejectionOf(store.recordConfirmedEffect(input()));

    expect(error).toBeInstanceOf(GitHubIssueReceiptStateError);
    expect((error as Error).message).toBe("Stored confirmed effect is invalid");
    expect(error).not.toHaveProperty("cause");
    expect(String(error)).not.toContain(storedOnlyRepositoryId);
    expect(database.beginCount()).toBe(1);
    expect(database.statements).toHaveLength(2);
  });
});
