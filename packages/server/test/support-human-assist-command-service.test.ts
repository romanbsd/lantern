import { describe, expect, it, vi } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import {
  ApplicationNotFoundError,
  ExternalActionConflictError,
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  canonicalSha256,
} from "@lantern/db";
import type { SupportHumanAssistProposalInput } from "@lantern/contracts";
import { SupportHumanAssistCommandService } from "../src/support-human-assist-command-service.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const otherApplicationId = "99999999-9999-4999-8999-999999999999";
const connectionId = "22222222-2222-4222-8222-222222222222";
const endpointId = "33333333-3333-4333-8333-333333333333";
const evidenceId = "44444444-4444-4444-8444-444444444444";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const providerState = {
  inboxId: "7",
  status: "open" as const,
  labels: ["billing"],
  assigneeId: null,
  teamId: null,
};

function input(
  action: SupportHumanAssistProposalInput["action"] = {
    operation: "private_note",
    content: "Investigated the crash",
  },
): SupportHumanAssistProposalInput {
  return {
    applicationId:
      applicationId as SupportHumanAssistProposalInput["applicationId"],
    connectionId:
      connectionId as SupportHumanAssistProposalInput["connectionId"],
    endpointId: endpointId as SupportHumanAssistProposalInput["endpointId"],
    externalConversationId: "555",
    idempotencyKey:
      "human-assist-key-01" as SupportHumanAssistProposalInput["idempotencyKey"],
    evidenceIds: [evidenceId],
    action,
  };
}

function harness(options?: {
  application?: Record<string, unknown> | null;
  connection?: Record<string, unknown> | null;
  endpoint?: Record<string, unknown> | null;
  evidence?: { applicationId: string } | null;
  existing?: ExternalAction | null;
  conflict?: boolean;
}) {
  const audits: Array<Record<string, unknown>> = [];
  const stored: ExternalAction[] = [];
  const service = new SupportHumanAssistCommandService(
    {
      list: vi.fn(async () =>
        options?.application === null
          ? []
          : [
              {
                id: applicationId,
                status: "active",
                controls: { externalActionsEnabled: true },
                ...(options?.application ?? {}),
              },
            ],
      ),
      companyId: vi.fn(async () => companyId),
    } as never,
    {
      findByIdempotencyKey: vi.fn(async () => options?.existing ?? null),
      propose: vi.fn(async (action: ExternalAction) => {
        if (options?.conflict) {
          throw new ExternalActionConflictError(
            "External-action idempotency key was reused for a different request",
          );
        }
        stored.push(action);
        return action;
      }),
    } as never,
    (async (event: Record<string, unknown>) => {
      audits.push(event);
    }) as never,
    {
      get: vi.fn(async () =>
        options?.connection === null
          ? null
          : {
              id: connectionId,
              companyId,
              applicationId,
              provider: "chatwoot",
              scope: "application",
              enabled: true,
              health: { status: "healthy" },
              secretRef: "CHATWOOT_API_TOKEN",
              capabilities: ["support.chatwoot.human_assist"],
              grantedScopes: ["chatwoot.conversations.human_assist"],
              accountIdentity:
                "https://chatwoot.example.com/api/v1/accounts/42",
              ...(options?.connection ?? {}),
            },
      ),
    } as never,
    {
      listEndpoints: vi.fn(async () =>
        options?.endpoint === null
          ? []
          : [
              {
                id: endpointId,
                applicationId,
                connectionId,
                provider: "chatwoot",
                endpointKind: "support_inbox",
                enabled: true,
                externalAccountId: "42",
                externalEndpointId: "7",
                ...(options?.endpoint ?? {}),
              },
            ],
      ),
    } as never,
    {
      get: vi.fn(async (appId: string) => {
        if (options?.evidence === null) return null;
        if (appId !== applicationId) return null;
        return {
          applicationId: options?.evidence?.applicationId ?? applicationId,
        };
      }),
    } as never,
    {
      chatwootAllowedHosts: ["chatwoot.example.com"],
      chatwootTimeoutMs: 1_000,
      loadSecret: () => "token",
      fetchImplementation: (async () =>
        new Response(
          JSON.stringify({
            id: 555,
            inbox_id: 7,
            status: providerState.status,
            labels: providerState.labels,
            meta: { assignee: null, team: null },
          }),
          { status: 200 },
        )) as typeof fetch,
    },
  );
  return { audits, service, stored };
}

describe("SupportHumanAssistCommandService", () => {
  it("proposes an exact approval bound to the conversation digest", async () => {
    const { audits, service, stored } = harness();
    const proposed = await service.propose(
      applicationId,
      input(),
      "operator-1",
    );
    expect(proposed.status).toBe("pending_approval");
    expect(proposed.riskClass).toBe(2);
    expect(proposed.approvalId).toEqual(expect.any(String));
    expect(proposed.requestSha256).toBe(canonicalSha256(proposed.request));
    expect(stored).toHaveLength(1);
    const metadata = audits[0]?.metadata as Record<string, unknown>;
    expect(metadata).toMatchObject({
      connectionId,
      endpointId,
      operation: "private_note",
      evidenceIds: [evidenceId],
      requestSha256: proposed.requestSha256,
    });
    expect(JSON.stringify(metadata)).not.toContain("Investigated the crash");
  });

  it("changes the approval digest when any material input changes", async () => {
    const first = harness();
    const second = harness();
    const left = await first.service.propose(
      applicationId,
      input(),
      "operator-1",
    );
    const right = await second.service.propose(
      applicationId,
      input({ operation: "add_label", label: "lantern:bug" }),
      "operator-1",
    );
    expect(left.requestSha256).not.toBe(right.requestSha256);
  });

  it("returns the original action for an identical idempotent replay", async () => {
    const existing = {
      id: "55555555-5555-4555-8555-555555555555",
      request: {},
    } as ExternalAction;
    const { service } = harness();
    const proposed = await service.propose(
      applicationId,
      input(),
      "operator-1",
    );
    existing.request = proposed.request;
    const replay = harness({ existing });
    await expect(
      replay.service.propose(applicationId, input(), "operator-1"),
    ).resolves.toBe(existing);
  });

  it("rejects the same key when the input changed", async () => {
    const { service } = harness({ conflict: true });
    await expect(
      service.propose(applicationId, input(), "operator-1"),
    ).rejects.toBeInstanceOf(ExternalActionConflictError);
  });

  it.each([
    ["missing application", { application: null }, ApplicationNotFoundError],
    [
      "missing connection",
      { connection: null },
      IntegrationConnectionNotFoundError,
    ],
    [
      "disabled external actions",
      { application: { controls: { externalActionsEnabled: false } } },
      IntegrationConnectionStateError,
    ],
    [
      "wrong provider",
      { connection: { provider: "mastodon" } },
      IntegrationConnectionStateError,
    ],
    [
      "missing capability",
      { connection: { capabilities: ["support.investigation.read"] } },
      IntegrationConnectionStateError,
    ],
    [
      "endpoint from another application",
      { endpoint: { applicationId: otherApplicationId } },
      IntegrationConnectionNotFoundError,
    ],
    [
      "cross-application evidence",
      { evidence: { applicationId: otherApplicationId } },
      IntegrationConnectionStateError,
    ],
  ] as const)("rejects %s", async (_name, options, error) => {
    const { service } = harness(options);
    await expect(
      service.propose(applicationId, input(), "operator-1"),
    ).rejects.toBeInstanceOf(error);
  });
});
