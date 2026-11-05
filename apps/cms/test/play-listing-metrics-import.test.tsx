/// <reference lib="dom" />
// @vitest-environment jsdom
import { TextDecoder } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  ApplicationIdSchema,
  playListingCsvRevision,
  type PayloadOperatorCommand,
  type PlayListingCsvPreview,
  type PlayListingCsvReceipt,
} from "@lantern/contracts";
import { PlayListingMetricsImport } from "../src/components/PlayListingMetricsImport.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";

vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));
vi.stubGlobal("TextDecoder", TextDecoder);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const applicationId = ApplicationIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const otherApplicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const metrics = [
  "store_listing_unique_user_install_clicks",
  "store_listing_install_intent_visitors",
  "store_listing_install_click_through_rate",
] as const;

function reportIndex(csv: string): number {
  const index = Number(csv.slice(-1));
  return Number.isInteger(index) && index >= 1 && index <= 3 ? index - 1 : 0;
}

function previewFor(
  csv: string,
  overrides: Partial<PlayListingCsvPreview> = {},
): PlayListingCsvPreview {
  const index = reportIndex(csv);
  return {
    applicationId,
    applicationName: "Mycologist",
    packageName: "com.example.mycologist",
    csvSha256: String(index + 1).repeat(64),
    previewSha256: String(index + 4).repeat(64),
    profile: playListingCsvRevision,
    timezone: "America/Los_Angeles",
    firstDay: `2026-11-0${index + 1}`,
    lastDay: `2026-11-0${index + 2}`,
    rowCount: 3,
    observationCount: index + 4,
    metrics: [metrics[index]!],
    warnings: [`Report ${index + 1} cannot verify application identity.`],
    ...overrides,
  };
}

function receiptFor(
  command: Extract<PayloadOperatorCommand, { type: "play_listing_csv.import" }>,
): PlayListingCsvReceipt {
  const preview = previewFor(command.input.csv);
  return {
    ...preview,
    requestId: command.input.requestId,
    artifactId: `${String(reportIndex(command.input.csv) + 1).repeat(8)}-4444-4444-8444-444444444444`,
    importedAt: "2026-11-04T12:00:00Z",
    scopeAttestation: "operator_declared_unfiltered_application",
    replayed: false,
  };
}

function resultFor(command: PayloadOperatorCommand) {
  if (command.type === "play_listing_csv.preview")
    return Response.json({ result: previewFor(command.input.csv) });
  if (command.type === "play_listing_csv.import")
    return Response.json({ result: receiptFor(command) });
  throw new Error(`Unexpected command: ${command.type}`);
}

type Upload = { name: string; csv: string };
function upload(name: string, csv: string): File {
  return {
    name,
    size: csv.length,
    arrayBuffer: async () => new TextEncoder().encode(csv).buffer,
  } as File;
}

let root: ReturnType<typeof createRoot> | undefined;
const host = document.createElement("div");
document.body.append(host);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function mount(
  props: {
    applicationId?: typeof applicationId;
    applicationName?: string;
    latestReceipt?: PlayListingCsvReceipt | null;
  } = {},
) {
  flushSync(() => {
    root = createRoot(host);
    root.render(
      <PlayListingMetricsImport
        applicationId={props.applicationId ?? applicationId}
        applicationName={props.applicationName ?? "Mycologist"}
        latestReceipt={props.latestReceipt ?? null}
      />,
    );
  });
}

function rerender(props: {
  applicationId: typeof applicationId;
  applicationName: string;
  latestReceipt?: PlayListingCsvReceipt | null;
}) {
  flushSync(() =>
    root!.render(
      <PlayListingMetricsImport
        applicationId={props.applicationId}
        applicationName={props.applicationName}
        latestReceipt={props.latestReceipt ?? null}
      />,
    ),
  );
}

function button(label: string) {
  return [...host.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  )!;
}

async function selectFiles(...uploads: Upload[]) {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", {
    configurable: true,
    value: uploads.map(({ name, csv }) => upload(name, csv)),
  });
  flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();
}

function click(element: HTMLElement) {
  flushSync(() => element.click());
}

function confirmScope() {
  const checkbox = host.querySelector<HTMLInputElement>(
    'input[type="checkbox"]',
  );
  if (!checkbox) throw new Error("Scope confirmation is not available");
  click(checkbox);
}

function callsOf<T extends PayloadOperatorCommand["type"]>(type: T) {
  return vi
    .mocked(submitLanternCommand)
    .mock.calls.map(([command]) => command)
    .filter(
      (command): command is Extract<PayloadOperatorCommand, { type: T }> =>
        command.type === type,
    );
}

afterEach(() => {
  flushSync(() => root?.unmount());
  root = undefined;
  host.replaceChildren();
  vi.mocked(submitLanternCommand).mockReset();
});

describe("Play listing CSV import", () => {
  it("previews and imports three independent reports after one scope confirmation", async () => {
    vi.mocked(submitLanternCommand).mockImplementation(async (command) =>
      resultFor(command),
    );
    mount();
    await selectFiles(
      { name: "clicks.csv", csv: "csv-1" },
      { name: "visitors.csv", csv: "csv-2" },
      { name: "rate.csv", csv: "csv-3" },
    );

    click(button("Preview all CSVs"));
    await settle();
    const previews = callsOf("play_listing_csv.preview");
    expect(previews).toHaveLength(3);
    expect(previews.map((command) => command.input.csv)).toEqual([
      "csv-1",
      "csv-2",
      "csv-3",
    ]);
    expect(host.textContent).toContain("2026-11-01");
    expect(host.textContent).toContain("4 observations");
    expect(host.textContent).toContain("5 observations");
    expect(host.textContent).toContain("6 observations");
    expect(host.textContent).toContain("Unique user install clicks");
    expect(host.textContent).toContain("Listing visitors eligible to install");
    expect(host.textContent).toContain("Install click-through rate");
    expect(host.textContent).toContain(
      "Report 1 cannot verify application identity.",
    );
    expect(button("Import confirmed reports")).toBeUndefined();

    confirmScope();
    click(button("Import confirmed reports"));
    await settle();
    const imports = callsOf("play_listing_csv.import");
    expect(imports).toHaveLength(3);
    expect(imports.map((command) => command.input.csv)).toEqual([
      "csv-1",
      "csv-2",
      "csv-3",
    ]);
    expect(imports.map((command) => command.input.previewSha256)).toEqual([
      "4".repeat(64),
      "5".repeat(64),
      "6".repeat(64),
    ]);
    expect(
      new Set(imports.map((command) => command.input.requestId)).size,
    ).toBe(3);
    expect(imports.map((command) => command.input.expectedPackageName)).toEqual(
      Array(3).fill("com.example.mycologist"),
    );
    expect(host.textContent).toContain("Status: Imported");
    expect(host.querySelectorAll("button").length).toBeGreaterThanOrEqual(3);
    expect(
      [...host.querySelectorAll("button")].filter(
        (candidate) => candidate.textContent?.trim() === "Reload measurements",
      ),
    ).toHaveLength(3);
    expect(host.textContent).toContain("Evidence artifact:");
  });

  it("keeps the existing single-file preview, confirmation, import and receipt reload flow", async () => {
    vi.mocked(submitLanternCommand).mockImplementation(async (command) =>
      resultFor(command),
    );
    mount();
    await selectFiles({ name: "clicks.csv", csv: "csv-1" });
    click(button("Preview all CSVs"));
    await settle();
    expect(callsOf("play_listing_csv.preview")).toHaveLength(1);
    confirmScope();
    click(button("Import confirmed reports"));
    await settle();
    expect(callsOf("play_listing_csv.import")).toHaveLength(1);
    expect(host.textContent).toContain("Status: Imported");
    click(button("Reload measurements"));
  });

  it("prevents every import when any preview fails", async () => {
    vi.mocked(submitLanternCommand).mockImplementation(async (command) => {
      if (
        command.type === "play_listing_csv.preview" &&
        command.input.csv === "csv-2"
      )
        return Response.json({ message: "Malformed report" }, { status: 400 });
      return resultFor(command);
    });
    mount();
    await selectFiles(
      { name: "clicks.csv", csv: "csv-1" },
      { name: "bad.csv", csv: "csv-2" },
    );
    click(button("Preview all CSVs"));
    await settle();
    expect(host.textContent).toContain("Malformed report");
    expect(host.textContent).toContain(
      "All selected files need valid previews",
    );
    expect(callsOf("play_listing_csv.import")).toHaveLength(0);
  });

  it.each([
    [
      "wrong application",
      (data: PlayListingCsvPreview) => ({
        ...data,
        applicationId: otherApplicationId,
      }),
    ],
    [
      "malformed preview",
      (data: PlayListingCsvPreview) => ({ ...data, csvSha256: "not-a-digest" }),
    ],
  ])("rejects a %s response before import", async (_label, transform) => {
    vi.mocked(submitLanternCommand).mockImplementation(async (command) => {
      if (command.type === "play_listing_csv.preview")
        return Response.json({
          result: transform(previewFor(command.input.csv)),
        });
      return resultFor(command);
    });
    mount();
    await selectFiles({ name: "clicks.csv", csv: "csv-1" });
    click(button("Preview all CSVs"));
    await settle();
    expect(host.textContent).toContain("Preview response was incomplete");
    expect(callsOf("play_listing_csv.import")).toHaveLength(0);
    expect(button("Import confirmed reports")).toBeUndefined();
  });

  it("rejects different package names and overlapping metrics across preview responses", async () => {
    vi.mocked(submitLanternCommand).mockImplementation(async (command) => {
      if (command.type === "play_listing_csv.preview") {
        const preview = previewFor(command.input.csv);
        return Response.json({
          result:
            command.input.csv === "csv-2"
              ? { ...preview, packageName: "com.example.other" }
              : preview,
        });
      }
      return resultFor(command);
    });
    mount();
    await selectFiles(
      { name: "clicks.csv", csv: "csv-1" },
      { name: "visitors.csv", csv: "csv-2" },
    );
    click(button("Preview all CSVs"));
    await settle();
    expect(host.textContent).toContain("different package names");
    expect(callsOf("play_listing_csv.import")).toHaveLength(0);

    vi.mocked(submitLanternCommand).mockReset();
    vi.mocked(submitLanternCommand).mockImplementation(async (command) => {
      if (command.type === "play_listing_csv.preview")
        return Response.json({
          result: {
            ...previewFor(command.input.csv),
            metrics: [metrics[0]],
          },
        });
      return resultFor(command);
    });
    await selectFiles(
      { name: "clicks.csv", csv: "csv-1" },
      { name: "clicks-again.csv", csv: "csv-2" },
    );
    click(button("Preview all CSVs"));
    await settle();
    expect(host.textContent).toContain("Reports with overlapping metrics");
    expect(callsOf("play_listing_csv.import")).toHaveLength(0);
  });

  it("closes the same-render double-click window before a preview request settles", async () => {
    let resolvePreview!: (response: Response) => void;
    vi.mocked(submitLanternCommand).mockImplementation(
      () => new Promise((resolve) => (resolvePreview = resolve)),
    );
    mount();
    await selectFiles({ name: "clicks.csv", csv: "csv-1" });
    const previewButton = button("Preview all CSVs");
    click(previewButton);
    click(previewButton);
    expect(callsOf("play_listing_csv.preview")).toHaveLength(1);
    resolvePreview(Response.json({ result: previewFor("csv-1") }));
    await settle();
    confirmScope();
    let resolveImport!: (response: Response) => void;
    vi.mocked(submitLanternCommand).mockImplementation(
      () => new Promise((resolve) => (resolveImport = resolve)),
    );
    const importButton = button("Import confirmed reports");
    click(importButton);
    click(importButton);
    expect(callsOf("play_listing_csv.import")).toHaveLength(1);
    resolveImport(
      Response.json({
        result: receiptFor(
          callsOf("play_listing_csv.import")[0] as Extract<
            PayloadOperatorCommand,
            { type: "play_listing_csv.import" }
          >,
        ),
      }),
    );
    await settle();
  });

  it("stops after a failed second import, then skips the first and retries the second ID before importing the third", async () => {
    let failSecond = true;
    vi.mocked(submitLanternCommand).mockImplementation(async (command) => {
      if (
        command.type === "play_listing_csv.import" &&
        command.input.csv === "csv-2" &&
        failSecond
      ) {
        failSecond = false;
        throw new Error("response lost");
      }
      return resultFor(command);
    });
    mount();
    await selectFiles(
      { name: "clicks.csv", csv: "csv-1" },
      { name: "visitors.csv", csv: "csv-2" },
      { name: "rate.csv", csv: "csv-3" },
    );
    click(button("Preview all CSVs"));
    await settle();
    confirmScope();
    click(button("Import confirmed reports"));
    await settle();

    expect(
      callsOf("play_listing_csv.import").map((command) => command.input.csv),
    ).toEqual(["csv-1", "csv-2"]);
    const firstRequestId = callsOf("play_listing_csv.import")[0]?.input
      .requestId;
    const secondRequestId = callsOf("play_listing_csv.import")[1]?.input
      .requestId;
    expect(firstRequestId).not.toBe(secondRequestId);
    expect(host.textContent).toContain("clicks.csv");
    expect(host.textContent).toContain("Imported");
    expect(host.textContent).toContain("Outcome unknown");
    expect(host.textContent).toContain("response lost");
    expect(host.textContent).toContain("rate.csv");
    expect(
      host.querySelector<HTMLInputElement>('input[type="file"]')?.disabled,
    ).toBe(true);
    expect(button("Preview all CSVs")).toBeUndefined();

    click(button("Retry remaining imports"));
    await settle();
    const imports = callsOf("play_listing_csv.import");
    expect(imports.map((command) => command.input.csv)).toEqual([
      "csv-1",
      "csv-2",
      "csv-2",
      "csv-3",
    ]);
    expect(imports[1]?.input.requestId).toBe(imports[2]?.input.requestId);
    expect(imports[0]?.input.requestId).toBe(firstRequestId);
    expect(host.querySelectorAll("button").length).toBeGreaterThanOrEqual(3);
    expect(host.textContent).toContain("Status: Imported");
    expect(
      [...host.querySelectorAll("button")].filter(
        (candidate) => candidate.textContent?.trim() === "Reload measurements",
      ),
    ).toHaveLength(3);
  });

  it("recovers a mismatched success receipt without allocating another request ID", async () => {
    let mismatch = true;
    vi.mocked(submitLanternCommand).mockImplementation(async (command) => {
      if (command.type === "play_listing_csv.import" && mismatch) {
        mismatch = false;
        return Response.json({
          result: { ...receiptFor(command), applicationId: otherApplicationId },
        });
      }
      return resultFor(command);
    });
    mount();
    await selectFiles({ name: "clicks.csv", csv: "csv-1" });
    click(button("Preview all CSVs"));
    await settle();
    confirmScope();
    click(button("Import confirmed reports"));
    await settle();
    expect(host.textContent).toContain("Outcome unknown");
    expect(host.textContent).not.toContain("Evidence artifact:");
    const requestId = callsOf("play_listing_csv.import")[0]!.input.requestId;
    click(button("Retry remaining imports"));
    await settle();
    expect(
      callsOf("play_listing_csv.import").map((call) => call.input.requestId),
    ).toEqual([requestId, requestId]);
    expect(host.textContent).toContain("Status: Imported");
  });
  it("snapshots the selection before clearing a live file input", async () => {
    vi.mocked(submitLanternCommand).mockImplementation(async (command) =>
      resultFor(command),
    );
    mount();
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const liveSelection = [upload("clicks.csv", "csv-1")];
    Object.defineProperty(input, "files", {
      configurable: true,
      get: () => liveSelection,
    });
    Object.defineProperty(input, "value", {
      configurable: true,
      set: () => {
        liveSelection.splice(0);
      },
    });
    flushSync(() =>
      input.dispatchEvent(new Event("change", { bubbles: true })),
    );
    await settle();
    expect(liveSelection).toHaveLength(0);
    expect(host.textContent).toContain("clicks.csv");
    click(button("Preview all CSVs"));
    await settle();
    expect(
      callsOf("play_listing_csv.preview").map((call) => call.input.csv),
    ).toEqual(["csv-1"]);
  });
  it("refuses a fourth file before preview or import dispatch", async () => {
    mount();
    await selectFiles(
      { name: "one.csv", csv: "csv-1" },
      { name: "two.csv", csv: "csv-2" },
      { name: "three.csv", csv: "csv-3" },
      { name: "four.csv", csv: "csv-1" },
    );
    expect(host.textContent).toContain("Choose no more than 3 CSV files");
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
  it("isolates application changes and does not dispatch the next old-scope import", async () => {
    let resolveFirst!: (response: Response) => void;
    vi.mocked(submitLanternCommand).mockImplementation((command) => {
      if (command.type === "play_listing_csv.preview")
        return Promise.resolve(resultFor(command));
      if (command.type === "play_listing_csv.import")
        return new Promise((resolve) => (resolveFirst = resolve));
      throw new Error(`Unexpected command: ${command.type}`);
    });
    mount();
    await selectFiles(
      { name: "clicks.csv", csv: "csv-1" },
      { name: "visitors.csv", csv: "csv-2" },
    );
    click(button("Preview all CSVs"));
    await settle();
    confirmScope();
    click(button("Import confirmed reports"));
    expect(callsOf("play_listing_csv.import")).toHaveLength(1);

    rerender({
      applicationId: otherApplicationId,
      applicationName: "Spore",
    });
    resolveFirst(
      Response.json({
        result: receiptFor(
          callsOf("play_listing_csv.import")[0] as Extract<
            PayloadOperatorCommand,
            { type: "play_listing_csv.import" }
          >,
        ),
      }),
    );
    await settle();
    expect(callsOf("play_listing_csv.import")).toHaveLength(1);
    expect(host.textContent).toContain("Spore");
    expect(host.textContent).not.toContain("clicks.csv");
    expect(host.textContent).not.toContain("visitors.csv");
    expect(host.textContent).not.toContain("Evidence artifact:");
  });

  it("preserves BOM bytes and rejects invalid UTF-8 before preview", async () => {
    vi.mocked(submitLanternCommand).mockImplementation(async (command) =>
      resultFor(command),
    );
    mount();
    await selectFiles({ name: "bom.csv", csv: "\uFEFFcsv-1" });
    click(button("Preview all CSVs"));
    await settle();
    const sent = callsOf("play_listing_csv.preview")[0];
    expect(sent?.type).toBe("play_listing_csv.preview");
    if (sent?.type !== "play_listing_csv.preview")
      throw new Error("Wrong preview command");
    expect(sent.input.csv).toBe("\uFEFFcsv-1");

    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [
        {
          name: "invalid.csv",
          size: 1,
          arrayBuffer: async () => new Uint8Array([255]).buffer,
        },
      ],
    });
    flushSync(() =>
      input.dispatchEvent(new Event("change", { bubbles: true })),
    );
    await settle();
    expect(host.textContent).toContain("Cannot read this file");
    expect(callsOf("play_listing_csv.preview")).toHaveLength(1);
  });

  it("shows the supplied current receipt and its reload control only for this application", () => {
    const imported = {
      ...previewFor("csv-1"),
      requestId: "33333333-3333-4333-8333-333333333333",
      artifactId: "44444444-4444-4444-8444-444444444444",
      importedAt: "2026-11-04T12:00:00Z",
      scopeAttestation: "operator_declared_unfiltered_application",
      replayed: false,
    } satisfies PlayListingCsvReceipt;
    mount({ latestReceipt: imported });
    expect(host.textContent).toContain(imported.artifactId);
    expect(button("Reload measurements")).toBeDefined();
    rerender({
      applicationId: otherApplicationId,
      applicationName: "Spore",
      latestReceipt: imported,
    });
    expect(host.textContent).not.toContain(imported.artifactId);
    expect(button("Reload measurements")).toBeUndefined();
  });
});
