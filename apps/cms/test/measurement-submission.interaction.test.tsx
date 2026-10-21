/// <reference lib="dom" />
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  ApplicationIdSchema,
  Ga4CollectionInputSchema,
  SearchConsoleCollectionInputSchema,
  GooglePlayListingCollectionInputSchema,
  AppleStoreListingCollectionInputSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";
import { useCollectionSubmission } from "../src/operator-ui/use-collection-submission.js";
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));
type Command = Extract<
  PayloadOperatorCommand,
  {
    type:
      | "ga4_collection.queue"
      | "search_console_collection.queue"
      | "google_play_listing_collection.queue"
      | "apple_store_listing_collection.queue";
  }
>;
type Intent = Omit<Command, "requestId">;
const app = ApplicationIdSchema.parse("11111111-1111-4111-8111-111111111111");
const connectionId = "22222222-2222-4222-8222-222222222222";
const intents: Intent[] = [
  {
    type: "ga4_collection.queue",
    applicationId: app,
    input: Ga4CollectionInputSchema.parse({
      connectionId,
      stream: "traffic",
      metrics: ["sessions"],
      identityCoverage: 0.5,
      attributionConfidence: 0.5,
      consentCaveat: "consented",
      coverageCaveat: "incomplete",
    }),
  },
  {
    type: "search_console_collection.queue",
    applicationId: app,
    input: SearchConsoleCollectionInputSchema.parse({
      connectionId,
      stream: "pages",
      expectedSiteUrl: "https://example.test/",
      metrics: ["clicks"],
      coverageConfidence: 0.5,
      attributionConfidence: 0.5,
      privacyCaveat: "aggregate",
      coverageCaveat: "top rows",
    }),
  },
  {
    type: "google_play_listing_collection.queue",
    applicationId: app,
    input: GooglePlayListingCollectionInputSchema.parse({
      connectionId,
      expectedAccountIdentity: "applications/com.example.spore",
      includeScreenshots: true,
    }),
  },
  {
    type: "apple_store_listing_collection.queue",
    applicationId: app,
    input: AppleStoreListingCollectionInputSchema.parse({
      connectionId,
      expectedAccountIdentity: "apps/123456789",
      platform: "IOS",
    }),
  },
];
function ack(command: PayloadOperatorCommand, patch: object = {}) {
  return Response.json({
    result: {
      id: "33333333-3333-4333-8333-333333333333",
      applicationId: "applicationId" in command ? command.applicationId : null,
      capability:
        command.type === "apple_store_listing_collection.queue"
          ? "store_listing.collect.apple"
          : command.type === "ga4_collection.queue"
            ? "measurement.collect.ga4"
            : command.type === "google_play_listing_collection.queue"
              ? "store_listing.collect.google_play"
              : "measurement.collect.search_console",
      input: "input" in command ? command.input : null,
      ...patch,
    },
  });
}
const container = document.createElement("div");
document.body.append(container);
let root: ReturnType<typeof createRoot> | undefined;
function Harness({ intent }: { intent: Intent }) {
  const [status, setStatus] = useState<{
    kind: "idle" | "loading" | "success" | "error";
    message?: string;
  }>({ kind: "idle" });
  const send = useCollectionSubmission(setStatus);
  return (
    <>
      <button onClick={() => void send(intent)}>Queue</button>
      <p>{status.message ?? status.kind}</p>
    </>
  );
}
const render = (intent: Intent) =>
  flushSync(() => {
    root ??= createRoot(container);
    root.render(<Harness intent={intent} />);
  });
const click = () => flushSync(() => container.querySelector("button")!.click());
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
afterEach(() => {
  flushSync(() => root?.unmount());
  root = undefined;
  vi.mocked(submitLanternCommand).mockReset();
});
describe("logical measurement queue submission", () => {
  it.each(intents)(
    "accepts persisted JSONB key reordering for $type",
    async (intent) => {
      vi.mocked(submitLanternCommand).mockImplementation(async (command) => {
        if (
          command.type !== "ga4_collection.queue" &&
          command.type !== "search_console_collection.queue" &&
          command.type !== "google_play_listing_collection.queue" &&
          command.type !== "apple_store_listing_collection.queue"
        )
          throw new Error("Unexpected fixture command");
        return ack(command, {
          input: Object.fromEntries(Object.entries(command.input).reverse()),
        });
      });
      render(intent);
      click();
      await settle();
      expect(container.textContent).toContain("request acknowledged");
      click();
      await settle();
      const calls = vi.mocked(submitLanternCommand).mock.calls;
      expect((calls[1]![0] as Command).requestId).not.toBe(
        (calls[0]![0] as Command).requestId,
      );
    },
  );
  it("validates settings before retaining an identity or dispatching", async () => {
    const intent = intents[0]!;
    render({ ...intent, input: { ...intent.input, rowLimit: 0 } });
    click();
    await settle();
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "Invalid request settings; no request sent",
    );
    vi.mocked(submitLanternCommand).mockImplementation(async (command) =>
      ack(command),
    );
    render(intent);
    click();
    await settle();
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("request acknowledged");
  });
  it.each(intents)(
    "retains $type identity across a lost response, blocks duplicate clicks and rotates only after acknowledgement",
    async (intent) => {
      let reject!: (error: Error) => void;
      vi.mocked(submitLanternCommand).mockImplementationOnce(
        () =>
          new Promise((_resolve, no) => {
            reject = no;
          }),
      );
      render(intent);
      click();
      click();
      expect(submitLanternCommand).toHaveBeenCalledTimes(1);
      reject(new Error("response lost after enqueue"));
      await settle();
      const first = vi.mocked(submitLanternCommand).mock
        .calls[0]![0] as Command;
      expect(first.requestId).toMatch(/^[a-f0-9-]{36}$/);
      expect(container.textContent).toContain("outcome not confirmed");
      vi.mocked(submitLanternCommand).mockImplementation(async (command) =>
        ack(command),
      );
      click();
      await settle();
      expect(vi.mocked(submitLanternCommand).mock.calls[1]![0]).toEqual(first);
      expect(container.textContent).toContain(
        "Queuing does not confirm completed execution or results",
      );
      click();
      await settle();
      expect(
        (vi.mocked(submitLanternCommand).mock.calls[2]![0] as Command)
          .requestId,
      ).not.toBe(first.requestId);
    },
  );
  it.each(["input", "applicationId", "type"])(
    "refuses changed unresolved %s without another dispatch",
    async (kind) => {
      const intent = intents[0]!;
      vi.mocked(submitLanternCommand).mockRejectedValue(new Error("lost"));
      render(intent);
      click();
      await settle();
      const changed =
        kind === "type"
          ? intents[1]!
          : kind === "applicationId"
            ? {
                ...intent,
                applicationId: ApplicationIdSchema.parse(connectionId),
              }
            : { ...intent, input: { ...intent.input, stream: "changed" } };
      render(changed);
      click();
      await settle();
      expect(submitLanternCommand).toHaveBeenCalledTimes(1);
      expect(container.textContent).toContain("Restore its original settings");
    },
  );
  it("refuses changed screenshot intent while a Play request is unresolved", async () => {
    const intent = intents[2]!;
    vi.mocked(submitLanternCommand).mockRejectedValue(new Error("lost"));
    render(intent);
    click();
    await settle();
    render({
      ...intent,
      input: { ...intent.input, includeScreenshots: false },
    });
    click();
    await settle();
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Restore its original settings");
  });
  describe.each(intents)("$type acknowledgement", (intent) => {
    it.each([
      "invalid-json",
      "http-error",
      "foreign-app",
      "foreign-capability",
      "wrong-input",
      "missing-id",
    ])("does not clear the request after %s", async (kind) => {
      vi.mocked(submitLanternCommand).mockImplementationOnce(
        async (command) => {
          if (kind === "invalid-json") return new Response("not-json");
          if (kind === "http-error")
            return new Response("unavailable", { status: 503 });
          return ack(
            command,
            kind === "foreign-app"
              ? { applicationId: connectionId }
              : kind === "foreign-capability"
                ? { capability: "other" }
                : kind === "wrong-input"
                  ? { input: { ...intent.input, stream: "other" } }
                  : { id: null },
          );
        },
      );
      render(intent);
      click();
      await settle();
      expect(container.textContent).toContain("outcome not confirmed");
      if (kind === "http-error")
        expect(container.textContent).toContain("HTTP 503");
      vi.mocked(submitLanternCommand).mockImplementation(async (command) =>
        ack(command),
      );
      click();
      await settle();
      expect(vi.mocked(submitLanternCommand).mock.calls[1]![0]).toEqual(
        vi.mocked(submitLanternCommand).mock.calls[0]![0],
      );
    });
  });
});
