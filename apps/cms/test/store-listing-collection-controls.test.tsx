/// <reference lib="dom" />
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { StoreListingCollectionControls } from "../src/components/StoreListingCollectionControls.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));
const applicationId = "11111111-1111-4111-8111-111111111111";
const connection = {
  id: "22222222-2222-4222-8222-222222222222",
  displayName: "Bound Play",
  accountIdentity: "applications/com.example.spore",
};
let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement;
function render(
  connections = [connection],
  app = applicationId,
  provider: "google_play" | "apple" = "google_play",
) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() =>
    root!.render(
      <StoreListingCollectionControls
        applicationId={app}
        connections={connections}
        provider={provider}
      />,
    ),
  );
}
function select(id = connection.id) {
  flushSync(() => {
    const node = container.querySelector("select")!;
    node.value = id;
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function submit() {
  flushSync(() =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}
function acknowledge(provider: "google_play" | "apple" = "google_play") {
  vi.mocked(submitLanternCommand).mockImplementation(async (command) => {
    if (
      command.type !== "google_play_listing_collection.queue" &&
      command.type !== "apple_store_listing_collection.queue"
    )
      throw new Error("Unexpected command family");
    if (
      command.type !==
      (provider === "apple"
        ? "apple_store_listing_collection.queue"
        : "google_play_listing_collection.queue")
    )
      throw new Error("Unexpected command");
    return Response.json({
      result: {
        id: "33333333-3333-4333-8333-333333333333",
        applicationId,
        capability:
          provider === "apple"
            ? "store_listing.collect.apple"
            : "store_listing.collect.google_play",
        input: command.input,
      },
    });
  });
}
afterEach(() => {
  flushSync(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.mocked(submitLanternCommand).mockReset();
  refresh.mockReset();
});
describe("operator listing collection controls", () => {
  const appleConnection = {
    ...connection,
    displayName: "Bound Apple",
    accountIdentity: "apps/123456789",
  };
  it("queues explicit native IOS metadata without screenshot or write fields", async () => {
    acknowledge("apple");
    render([appleConnection], applicationId, "apple");
    expect(container.textContent).toContain("Collect native Apple listing");
    expect(
      container.querySelector<HTMLInputElement>("input[type=checkbox]")
        ?.checked,
    ).toBe(false);
    expect(container.querySelector("button")?.disabled).toBe(true);
    select();
    submit();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(vi.mocked(submitLanternCommand).mock.calls[0]![0]).toEqual({
      type: "apple_store_listing_collection.queue",
      applicationId,
      requestId: expect.any(String),
      input: {
        connectionId: connection.id,
        expectedAccountIdentity: "apps/123456789",
        platform: "IOS",
      },
    });
    expect(container.textContent).toContain(
      "Queuing does not confirm completed execution or results",
    );
    expect(container.textContent).toContain("new proposal and approval");
  });
  it("queues explicit Apple screenshot capture while retaining the metadata-only default", async () => {
    acknowledge("apple");
    render([appleConnection], applicationId, "apple");
    select();
    flushSync(() =>
      container
        .querySelector<HTMLInputElement>("input[type=checkbox]")!
        .click(),
    );
    submit();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(vi.mocked(submitLanternCommand).mock.calls[0]![0]).toMatchObject({
      type: "apple_store_listing_collection.queue",
      input: {
        expectedAccountIdentity: "apps/123456789",
        platform: "IOS",
        includeScreenshots: true,
      },
    });
    expect(container.textContent).toContain("not an original-upload checksum");
  });

  it("retains the Apple screenshot flag and request identity after an ambiguous response", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValueOnce(new Error("lost"));
    render([appleConnection], applicationId, "apple");
    select();
    flushSync(() =>
      container
        .querySelector<HTMLInputElement>("input[type=checkbox]")!
        .click(),
    );
    submit();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("outcome not confirmed"),
    );
    const original = vi.mocked(submitLanternCommand).mock.calls[0]![0];
    expect(original).toMatchObject({ input: { includeScreenshots: true } });
    acknowledge("apple");
    submit();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(vi.mocked(submitLanternCommand).mock.calls[1]![0]).toEqual(original);
  });

  it.each(["removed", "rebound"])(
    "retains a lost native request and its original %s binding",
    async (change) => {
      vi.mocked(submitLanternCommand).mockRejectedValueOnce(new Error("lost"));
      render([appleConnection], applicationId, "apple");
      select();
      submit();
      submit();
      await vi.waitFor(() =>
        expect(container.textContent).toContain("outcome not confirmed"),
      );
      expect(submitLanternCommand).toHaveBeenCalledOnce();
      const original = vi.mocked(submitLanternCommand).mock.calls[0]![0];
      flushSync(() =>
        root!.render(
          <StoreListingCollectionControls
            provider="apple"
            applicationId={applicationId}
            connections={
              change === "removed"
                ? []
                : [{ ...appleConnection, accountIdentity: "apps/999999999" }]
            }
          />,
        ),
      );
      expect(container.querySelector("select")?.value).toBe(connection.id);
      expect(
        container.querySelector("select")?.selectedOptions[0]?.textContent,
      ).toContain("original request binding");
      expect(container.textContent).toContain(
        "original connection is no longer offered",
      );
      acknowledge("apple");
      submit();
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      expect(vi.mocked(submitLanternCommand).mock.calls[1]![0]).toEqual(
        original,
      );
      flushSync(() =>
        Array.from(container.querySelectorAll("button"))
          .find((node) => node.textContent === "Start another collection")!
          .click(),
      );
      if (change === "removed") {
        expect(container.querySelector("form")).toBeNull();
        expect(container.textContent).toContain("configured Apple app");
      } else {
        expect(container.querySelector("select")?.value).toBe("");
        expect(container.querySelector("button")?.disabled).toBe(true);
      }
    },
  );
  it("clears an unlocked native selection when the same connection ID changes account", () => {
    render([appleConnection], applicationId, "apple");
    select();
    flushSync(() =>
      root!.render(
        <StoreListingCollectionControls
          provider="apple"
          applicationId={applicationId}
          connections={[
            { ...appleConnection, accountIdentity: "apps/999999999" },
          ]}
        />,
      ),
    );
    expect(container.querySelector("select")?.value).toBe("");
    expect(container.querySelector("button")?.disabled).toBe(true);
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
  it("shows an honest unavailable state without a binding", () => {
    render([]);
    expect(container.textContent).toContain("No healthy application-scoped");
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      `/applications/${applicationId}/runs`,
    );
  });
  it("requires explicit connection selection and defaults to metadata-only", async () => {
    acknowledge();
    render();
    expect(container.querySelector("button")?.disabled).toBe(true);
    expect(container.querySelector<HTMLInputElement>("input")?.checked).toBe(
      false,
    );
    select();
    submit();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Capability run queued"),
    );
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]![0]).toEqual({
      type: "google_play_listing_collection.queue",
      applicationId,
      requestId: expect.any(String),
      input: {
        connectionId: connection.id,
        expectedAccountIdentity: connection.accountIdentity,
        includeScreenshots: false,
      },
    });
    expect(container.textContent).toContain(
      "Queuing does not confirm completed execution or results",
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(container.querySelector("button")?.disabled).toBe(true);
  });
  it("retains opted-in intent through duplicate events and a lost response, then rotates only for a deliberate new operation", async () => {
    let reject!: (error: Error) => void;
    vi.mocked(submitLanternCommand).mockImplementationOnce(
      () =>
        new Promise((_yes, no) => {
          reject = no;
        }),
    );
    render();
    select();
    flushSync(() =>
      container.querySelector<HTMLInputElement>("input")!.click(),
    );
    submit();
    submit();
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    expect(container.querySelector("fieldset")?.disabled).toBe(true);
    const first = vi.mocked(submitLanternCommand).mock.calls[0]![0];
    if (first.type !== "google_play_listing_collection.queue")
      throw new Error("Unexpected fixture command");
    expect(first).toMatchObject({ input: { includeScreenshots: true } });
    reject(new Error("response lost"));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("outcome not confirmed"),
    );
    expect(container.textContent).toContain("Do not reload");
    expect(refresh).not.toHaveBeenCalled();
    acknowledge();
    submit();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(vi.mocked(submitLanternCommand).mock.calls[1]![0]).toEqual(first);
    expect(container.textContent).not.toContain(
      "A retry retains that exact binding",
    );
    flushSync(() =>
      Array.from(container.querySelectorAll("button"))
        .find((node) => node.textContent === "Start another collection")!
        .click(),
    );
    select();
    submit();
    await vi.waitFor(() =>
      expect(submitLanternCommand).toHaveBeenCalledTimes(3),
    );
    const next = vi.mocked(submitLanternCommand).mock.calls[2]![0];
    expect(next).toMatchObject({
      input: { ...first.input, includeScreenshots: false },
    });
    expect(
      "requestId" in next &&
        "requestId" in first &&
        next.requestId !== first.requestId,
    ).toBe(true);
  });
  it("refuses an invalid application before sending or locking", () => {
    render([connection], "not-a-uuid");
    select();
    submit();
    expect(container.textContent).toContain(
      "Invalid application; no request sent",
    );
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.querySelector("fieldset")?.disabled).toBe(false);
  });
  it("keeps the original unresolved binding visible and replayable when fresh options disappear", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValueOnce(new Error("lost"));
    render();
    select();
    submit();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("outcome not confirmed"),
    );
    const first = vi.mocked(submitLanternCommand).mock.calls[0]![0];
    flushSync(() =>
      root!.render(
        <StoreListingCollectionControls
          applicationId={applicationId}
          connections={[]}
        />,
      ),
    );
    expect(container.textContent).toContain("no longer offered");
    expect(container.querySelector("select")?.value).toBe(connection.id);
    acknowledge();
    submit();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(vi.mocked(submitLanternCommand).mock.calls[1]![0]).toEqual(first);
    expect(container.textContent).not.toContain(
      "original connection is no longer offered",
    );
    flushSync(() =>
      Array.from(container.querySelectorAll("button"))
        .find((node) => node.textContent === "Start another collection")!
        .click(),
    );
    expect(container.querySelector("form")).toBeNull();
    expect(container.textContent).toContain("No healthy application-scoped");
  });
  it("does not submit a stale selection removed before its first request", () => {
    render();
    select();
    flushSync(() =>
      root!.render(
        <StoreListingCollectionControls
          applicationId={applicationId}
          connections={[]}
        />,
      ),
    );
    expect(container.querySelector("form")).toBeNull();
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
  it("requires a new explicit choice after a pre-submit binding rotation", () => {
    render();
    select();
    const replacement = {
      ...connection,
      id: "44444444-4444-4444-8444-444444444444",
    };
    flushSync(() =>
      root!.render(
        <StoreListingCollectionControls
          applicationId={applicationId}
          connections={[replacement]}
        />,
      ),
    );
    expect(container.querySelector("select")?.value).toBe("");
    expect(container.querySelector("button")?.disabled).toBe(true);
    submit();
    expect(container.textContent).toContain(
      "Choose a currently available connection",
    );
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
  it("does not silently restore a pre-submit selection when its binding returns", () => {
    render();
    select();
    flushSync(() =>
      root!.render(
        <StoreListingCollectionControls
          applicationId={applicationId}
          connections={[]}
        />,
      ),
    );
    flushSync(() =>
      root!.render(
        <StoreListingCollectionControls
          applicationId={applicationId}
          connections={[connection]}
        />,
      ),
    );
    expect(container.querySelector("select")?.value).toBe("");
    expect(container.querySelector("button")?.disabled).toBe(true);
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
  it.each([
    { ...connection, id: "invalid-connection" },
    { ...connection, accountIdentity: "unbound-account" },
  ])("refuses malformed option settings before sending", (option) => {
    render([option]);
    select(option.id);
    submit();
    expect(container.textContent).toContain(
      "Invalid connection settings; no request sent",
    );
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.querySelector("fieldset")?.disabled).toBe(false);
  });
});
