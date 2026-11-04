/// <reference lib="dom" />
// @vitest-environment jsdom
import { TextDecoder } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  ApplicationIdSchema,
  playListingCsvRevision,
} from "@lantern/contracts";
import { PlayListingMetricsImport } from "../src/components/PlayListingMetricsImport.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));
vi.stubGlobal("TextDecoder", TextDecoder);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const applicationId = ApplicationIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const preview = {
  applicationId,
  applicationName: "Mycologist",
  packageName: "com.example.mycologist",
  csvSha256: "a".repeat(64),
  previewSha256: "b".repeat(64),
  profile: playListingCsvRevision,
  timezone: "America/Los_Angeles",
  firstDay: "2026-10-30",
  lastDay: "2026-11-01",
  rowCount: 3,
  observationCount: 3,
  metrics: ["store_listing_unique_user_install_clicks"],
  warnings: ["File cannot verify application identity."],
};
const receipt = {
  ...preview,
  requestId: "33333333-3333-4333-8333-333333333333",
  artifactId: "44444444-4444-4444-8444-444444444444",
  importedAt: "2026-11-04T12:00:00Z",
  scopeAttestation: "operator_declared_unfiltered_application",
  replayed: false,
};
let root: ReturnType<typeof createRoot> | undefined;
const host = document.createElement("div");
document.body.append(host);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
function mount() {
  flushSync(() => {
    root = createRoot(host);
    root.render(
      <PlayListingMetricsImport
        applicationId={applicationId}
        applicationName="Mycologist"
      />,
    );
  });
}
function button(label: string) {
  return [...host.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  )!;
}
async function choose(content = "csv") {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [
      {
        size: content.length,
        arrayBuffer: async () => new TextEncoder().encode(content).buffer,
      },
    ],
  });
  flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();
}
function click(element: HTMLElement) {
  flushSync(() => element.click());
}
afterEach(() => {
  flushSync(() => root?.unmount());
  root = undefined;
  vi.mocked(submitLanternCommand).mockReset();
});
describe("Play listing CSV import", () => {
  it("requires preview and confirmation, preserves logical request across ambiguous retry and clears scope on a new file", async () => {
    vi.mocked(submitLanternCommand).mockImplementation(async (command) => {
      if (command.type === "play_listing_csv.preview")
        return Response.json({ result: preview });
      throw new Error("response lost");
    });
    mount();
    await choose();
    click(button("Preview CSV"));
    await settle();
    expect(host.textContent).toContain("Unique user install clicks");
    expect(host.textContent).toContain("America/Los_Angeles");
    expect(button("Import confirmed CSV").disabled).toBe(true);
    click(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    click(button("Import confirmed CSV"));
    await settle();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "response lost",
    );
    click(button("Import confirmed CSV"));
    await settle();
    const calls = vi
      .mocked(submitLanternCommand)
      .mock.calls.map((c) => c[0])
      .filter((c) => c.type === "play_listing_csv.import");
    expect(calls).toHaveLength(2);
    expect(calls[0]?.input.requestId).toBe(calls[1]?.input.requestId);
    await choose("different csv");
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    click(button("Preview CSV"));
    await settle();
    expect(
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked,
    ).toBe(false);
  });
  it("preserves the prepared preview on file chooser cancellation and resets the input for same-name files", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ result: preview }),
    );
    mount();
    await choose();
    const fileInput =
      host.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(fileInput.value).toBe("");
    click(button("Preview CSV"));
    await settle();
    Object.defineProperty(fileInput, "files", {
      configurable: true,
      value: [],
    });
    flushSync(() =>
      fileInput.dispatchEvent(new Event("change", { bubbles: true })),
    );
    await settle();
    expect(host.querySelector('input[type="checkbox"]')).not.toBeNull();
  });
  it("preserves a UTF-8 BOM for exact immutable artifact bytes", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ result: preview }),
    );
    mount();
    await choose("\uFEFFDate\n");
    click(button("Preview CSV"));
    await settle();
    const sent = vi.mocked(submitLanternCommand).mock.calls[0]?.[0];
    expect(sent?.type).toBe("play_listing_csv.preview");
    if (sent?.type !== "play_listing_csv.preview")
      throw new Error("Wrong preview command");
    expect(sent.input.csv).toBe("\uFEFFDate\n");
  });

  it("shows refreshed receipt props without losing the prepared operation", () => {
    mount();
    flushSync(() =>
      root!.render(
        <PlayListingMetricsImport
          applicationId={applicationId}
          applicationName="Mycologist"
          latestReceipt={receipt as never}
        />,
      ),
    );
    expect(host.textContent).toContain(receipt.artifactId);
  });

  it("shows a durable receipt only after a validated response", async () => {
    vi.mocked(submitLanternCommand).mockImplementation(async (command) =>
      Response.json({
        result:
          command.type === "play_listing_csv.preview"
            ? preview
            : {
                ...receipt,
                requestId:
                  command.type === "play_listing_csv.import"
                    ? command.input.requestId
                    : receipt.requestId,
              },
      }),
    );
    mount();
    await choose();
    click(button("Preview CSV"));
    await settle();
    click(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    click(button("Import confirmed CSV"));
    await settle();
    expect(host.textContent).toContain(receipt.artifactId);
    expect(host.textContent).toContain("declared by the operator");
  });
  it("rejects mismatched application preview and invalid UTF-8 without import admission", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({
        result: {
          ...preview,
          applicationId: "11111111-1111-4111-8111-111111111111",
        },
      }),
    );
    mount();
    await choose();
    click(button("Preview CSV"));
    await settle();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "incomplete",
    );
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [
        { size: 1, arrayBuffer: async () => new Uint8Array([255]).buffer },
      ],
    });
    flushSync(() =>
      input.dispatchEvent(new Event("change", { bubbles: true })),
    );
    await settle();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "UTF-8",
    );
  });
});
