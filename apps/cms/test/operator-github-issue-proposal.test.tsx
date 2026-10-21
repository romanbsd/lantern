/// <reference lib="dom" />
// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  githubIssueContentBodySeparator,
  githubIssueMarkerPrefix,
  githubIssueMarkerSuffix,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { OperatorGitHubIssueProposal } from "../src/components/OperatorGitHubIssueProposal.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";

vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

const app = "11111111-1111-4111-8111-111111111111";
const item = "22222222-2222-4222-8222-222222222222";
const binding = "33333333-3333-4333-8333-333333333333";
const connection = "44444444-4444-4444-8444-444444444444";
const foreignConnection = "55555555-5555-4555-8555-555555555555";
const bindings = [
  {
    id: binding,
    owner: "lantern-team",
    name: "mobile-app",
    repositoryIdentity: "github://installations/7/repositories/9",
    allowedBaseBranches: ["main", "release/1"],
  },
];
const connections = [
  {
    id: connection,
    displayName: "Team account",
    accountIdentity: "github://installations/7/repositories/9",
  },
  {
    id: foreignConnection,
    displayName: "Other account",
    accountIdentity: "github://installations/7/repositories/10",
  },
];

describe("OperatorGitHubIssueProposal", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    vi.mocked(submitLanternCommand).mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
  });

  it("offers only matching account choices and disables submission without configuration", () => {
    render({ bindings: [], writeConnections: [] });
    expect(container.textContent).toContain(
      "Configure an enabled repository binding",
    );
    expect(submitButton().disabled).toBe(true);

    render({});
    choose(0, binding);
    const accountSelect = container.querySelectorAll("select")[2]!;
    expect(
      [...accountSelect.options].map((option) => option.textContent),
    ).toEqual([
      "Choose matching account",
      "Team account — github://installations/7/repositories/9",
    ]);
    expect(accountSelect.textContent).not.toContain("Other account");
  });

  it("refuses a manually supplied mismatched account ID", async () => {
    render({});
    choose(0, binding);
    choose(1, "main");
    choose(2, foreignConnection);
    fill("title", "Create a useful issue");
    fill("body", "Exact request body");
    await submit();
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain("matching write account");
  });

  it("records exact proposal text and retains the identical command and key after a lost response", async () => {
    vi.mocked(submitLanternCommand)
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockImplementationOnce(async (command) =>
        Response.json({ result: actionReceipt(command) }),
      );
    render({});
    choose(0, binding);
    choose(1, "release/1");
    choose(2, connection);
    fill("title", "  Keep this exact title  ");
    fill("body", "First line\n\nSecond line  ");
    await submit();
    expect(container.textContent).toContain("Retry will use the same proposal");
    const first = vi.mocked(submitLanternCommand).mock.calls[0]!;
    expect(first[0]).toMatchObject({
      type: "github_issue_create.propose",
      applicationId: app,
      input: {
        bindingId: binding,
        roadmapItemId: item,
        writeConnectionId: connection,
        baseBranch: "release/1",
        title: "  Keep this exact title  ",
        body: "First line\n\nSecond line  ",
      },
    });

    const retry = container.querySelector<HTMLButtonElement>(
      "button[type=button]",
    )!;
    await clickRetry(retry);
    const second = vi.mocked(submitLanternCommand).mock.calls[1]!;
    expect(second).toEqual(first);
    expect(container.textContent).toContain("Local proposal recorded");
    expect(container.textContent).toContain(
      "This form did not approve or dispatch a GitHub issue",
    );
    expect(container.querySelector('a[href="/approvals"]')).not.toBeNull();
  });

  it("does not dispatch twice while the first request is in flight", async () => {
    let resolve!: (value: Response) => void;
    vi.mocked(submitLanternCommand).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    render({});
    completeFields();
    const form = container.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
    await act(async () =>
      resolve(
        Response.json({
          result: actionReceipt(
            vi.mocked(submitLanternCommand).mock.calls[0]![0],
          ),
        }),
      ),
    );
    expect(container.textContent).toContain("Local proposal recorded");
  });

  it("keeps malformed and foreign acknowledgements unresolved, then permits a deliberate fresh submit after 409", async () => {
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(
        Response.json({
          result: {
            ...actionReceipt(),
            applicationId: "99999999-9999-4999-8999-999999999999",
          },
        }),
      )
      .mockResolvedValueOnce(new Response("conflict", { status: 409 }))
      .mockImplementationOnce(async (command) =>
        Response.json({ result: actionReceipt(command) }),
      );
    render({});
    completeFields();
    await submit();
    expect(container.textContent).toContain("did not match this proposal");
    const attempt = vi.mocked(submitLanternCommand).mock.calls[0]!;
    await clickRetry(
      container.querySelector<HTMLButtonElement>("button[type=button]")!,
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[1]).toEqual(attempt);
    expect(container.textContent).toContain("was rejected (409)");
    await submit();
    const fresh = vi.mocked(submitLanternCommand).mock.calls[2]!;
    expect(fresh[0]).not.toEqual(attempt[0]);
    expect(fresh[1]).not.toEqual(attempt[1]);
    expect(container.textContent).toContain("Local proposal recorded");
  });

  it.each([
    "malformed envelope",
    "foreign application",
    "foreign roadmap item",
    "foreign binding",
    "foreign write connection",
    "changed title",
    "changed body",
    "invalid request digest",
  ])(
    "retains the exact attempt after a %s acknowledgement",
    async (failure) => {
      vi.mocked(submitLanternCommand)
        .mockImplementationOnce(async (command) =>
          Response.json(mismatchedReceipt(command, failure)),
        )
        .mockRejectedValueOnce(new Error("retry remains unresolved"));
      render({});
      completeFields();
      await submit();
      expect(container.textContent).toContain("did not match this proposal");
      const original = vi.mocked(submitLanternCommand).mock.calls[0]!;
      await clickRetry(
        container.querySelector<HTMLButtonElement>("button[type=button]")!,
      );
      expect(vi.mocked(submitLanternCommand).mock.calls[1]).toEqual(original);
      expect(container.textContent).toContain("same proposal and request key");
    },
  );

  it("retains a proposal across option changes without redirecting the retry", async () => {
    vi.mocked(submitLanternCommand)
      .mockRejectedValueOnce(new Error("lost"))
      .mockImplementationOnce(async (command) =>
        Response.json({ result: actionReceipt(command) }),
      );
    render({});
    completeFields();
    await submit();
    const original = vi.mocked(submitLanternCommand).mock.calls[0]!;
    render({
      applicationId: "66666666-6666-4666-8666-666666666666",
      roadmapItemId: "66666666-6666-4666-8666-666666666666",
    });
    await clickRetry(
      container.querySelector<HTMLButtonElement>("button[type=button]")!,
    );
    expect(vi.mocked(submitLanternCommand)).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("page scope changed");
    render({});
    await clickRetry(
      container.querySelector<HTMLButtonElement>("button[type=button]")!,
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[1]).toEqual(original);
    expect(container.textContent).toContain("Local proposal recorded");
  });

  it("keeps the proposal unresolved when the acknowledgement action ID is malformed", async () => {
    vi.mocked(submitLanternCommand)
      .mockImplementationOnce(async (command) => {
        const result = structuredClone(actionReceipt(command));
        result.id = "not-a-uuid";
        return Response.json({ result });
      })
      .mockRejectedValueOnce(new Error("retry remains unresolved"));
    render({});
    completeFields();
    await submit();
    const original = vi.mocked(submitLanternCommand).mock.calls[0]!;
    expect(container.textContent).toContain("did not match this proposal");
    await clickRetry(
      container.querySelector<HTMLButtonElement>("button[type=button]")!,
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[1]).toEqual(original);
  });

  function render(
    overrides: Partial<{
      applicationId: string;
      roadmapItemId: string;
      bindings: typeof bindings;
      writeConnections: typeof connections;
    }> = {},
  ) {
    act(() =>
      root.render(
        <OperatorGitHubIssueProposal
          applicationId={app}
          roadmapItemId={item}
          bindings={bindings}
          writeConnections={connections}
          {...overrides}
        />,
      ),
    );
  }

  function choose(index: number, value: string) {
    const element = container.querySelectorAll("select")[index]!;
    setValue(element, value);
  }

  function fill(label: "title" | "body", value: string) {
    const element = container.querySelector(
      label === "title" ? "input" : "textarea",
    )!;
    setValue(element, value);
  }

  function setValue(
    element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
    value: string,
  ) {
    const prototype =
      element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      element,
      value,
    );
    act(() => {
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  function completeFields() {
    choose(0, binding);
    choose(1, "main");
    choose(2, connection);
    fill("title", "Create a useful issue");
    fill("body", "Exact request body");
  }

  async function submit() {
    await act(async () => {
      container
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
      await Promise.resolve();
    });
  }

  async function clickRetry(button: HTMLButtonElement) {
    await act(async () => {
      button.click();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  function submitButton() {
    return container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  }

  function actionReceipt(
    command: PayloadOperatorCommand = {
      type: "github_issue_create.propose",
      applicationId: app as never,
      input: {
        requestId: "req-0000000000000000",
        bindingId: binding as never,
        roadmapItemId: item as never,
        writeConnectionId: connection as never,
        baseBranch: "main",
        title: "Create a useful issue",
        body: "Exact request body",
      },
    } as never,
  ) {
    if (command.type !== "github_issue_create.propose")
      throw new Error("Expected GitHub issue proposal command");
    const input = command.input;
    const requestApp = command.applicationId;
    const requestItem = input.roadmapItemId;
    const requestBinding = input.bindingId;
    const marker = `${githubIssueMarkerPrefix}${requestApp}:${requestBinding}:${requestItem}${githubIssueMarkerSuffix}`;
    return {
      id: "77777777-7777-4777-8777-777777777777",
      applicationId: requestApp,
      capability: "repository.issue.create.github",
      type: "external_action",
      status: "succeeded",
      requestSha256: "c".repeat(64),
      request: {
        schemaVersion: "1.0.0",
        kind: "github_issue_create",
        provider: "github",
        adapterRevision: "github-issue-create.v1",
        applicationId: requestApp,
        content: {
          schemaVersion: "1.0.0",
          applicationId: requestApp,
          bindingId: requestBinding,
          roadmapItemId: requestItem,
          title: input.title,
          body: `${input.body}${githubIssueContentBodySeparator}${marker}`,
          marker,
          contentSha256: "a".repeat(64),
        },
        repository: {
          bindingId: requestBinding,
          version: 1,
          readConnectionId: "88888888-8888-4888-8888-888888888888",
          repositoryIdentity: "github://installations/7/repositories/9",
          owner: "lantern-team",
          name: "mobile-app",
          baseBranch: input.baseBranch,
        },
        decision: {
          id: "99999999-9999-4999-8999-999999999999",
          requestSha256: "b".repeat(64),
          citedEvidenceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          policyVersion: "1.0.0",
        },
        writeConnection: {
          id: input.writeConnectionId,
          version: 1,
          manifestRevision: "github-issue-write.v1",
          accountIdentity: "github://installations/7/repositories/9",
        },
        previewDiff: [{ type: "CREATE", path: ["title"], value: input.title }],
      },
    };
  }

  function mismatchedReceipt(
    command: PayloadOperatorCommand,
    failure: string,
  ): unknown {
    if (failure === "malformed envelope") return { result: null };
    const receipt = structuredClone(actionReceipt(command)) as {
      applicationId: string;
      requestSha256: string;
      request: {
        content: {
          applicationId: string;
          bindingId: string;
          roadmapItemId: string;
          title: string;
          body: string;
        };
        repository: { bindingId: string };
        writeConnection: { id: string };
      };
    };
    if (failure === "foreign application")
      receipt.applicationId = "99999999-9999-4999-8999-999999999999";
    if (failure === "foreign roadmap item")
      receipt.request.content.roadmapItemId =
        "99999999-9999-4999-8999-999999999999";
    if (failure === "foreign binding") {
      receipt.request.content.bindingId =
        "99999999-9999-4999-8999-999999999999";
      receipt.request.repository.bindingId =
        "99999999-9999-4999-8999-999999999999";
    }
    if (failure === "foreign write connection")
      receipt.request.writeConnection.id = foreignConnection;
    if (failure === "changed title")
      receipt.request.content.title = `${receipt.request.content.title}!`;
    if (failure === "changed body")
      receipt.request.content.body = `${receipt.request.content.body}!`;
    if (failure === "invalid request digest") receipt.requestSha256 = "invalid";
    return { result: receipt };
  }
});
