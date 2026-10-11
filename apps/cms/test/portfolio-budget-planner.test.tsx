/// <reference lib="dom" />
// @vitest-environment jsdom
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortfolioBudgetPlanner } from "../src/components/PortfolioBudgetPlanner.js";
const snapshotAt = "2026-10-12T00:00:00.000Z";
const applications = [
  {
    applicationId: "11111111-1111-4111-8111-111111111111",
    name: "Spore",
    spentMicros: "70000000",
    reservedMicros: "10000000",
    remainingMicros: "20000000",
  },
  {
    applicationId: "22222222-2222-4222-8222-222222222222",
    name: "Mycologist",
    spentMicros: "10000000",
    reservedMicros: "10000000",
    remainingMicros: "80000000",
  },
];
let root: Root;
let container: HTMLDivElement;
const fetchMock = vi.fn();
function change(label: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`,
  )!;
  flushSync(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function submit() {
  flushSync(() =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}
describe("operator planning preview", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    flushSync(() =>
      root.render(
        <PortfolioBudgetPlanner
          snapshotAt={snapshotAt}
          applications={applications}
        />,
      ),
    );
  });
  afterEach(() => {
    flushSync(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
  it("previews capped allocations without a request, ledger mutation or dispatch control", () => {
    change("Planning pot (USD)", "50");
    submit();
    expect(container.textContent).toContain(
      "Spore: $20 (capped by displayed headroom)",
    );
    expect(container.textContent).toContain("Mycologist: $30 (weighted share)");
    expect(container.textContent).toContain(
      "No funds reserved; no dispatch permission granted.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      Array.from(container.querySelectorAll("button")).map(
        (button) => button.textContent,
      ),
    ).toEqual(["Preview split"]);
  });
  it("supports explicit exclusion, excess pot, and micro-dollar input without losing money", () => {
    change("Planning pot (USD)", "100.000001");
    change("Priority for Spore", "0");
    submit();
    expect(container.textContent).toContain(
      "$80 allocated; $20.000001 unallocated",
    );
    expect(container.textContent).toContain(
      "Spore: $0 (excluded zero priority)",
    );
  });
  it.each(["-1", "1e3", "0.0000001", "01", "", "9999999999999"])(
    "refuses malformed/overflow USD input %s",
    (value) => {
      change("Planning pot (USD)", value);
      submit();
      expect(container.querySelector('[role="alert"]')).not.toBeNull();
      expect(container.textContent).not.toContain("Planning only —");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
  it("refuses blank priority and clears a previous result before showing a refusal", () => {
    change("Planning pot (USD)", "50");
    submit();
    change("Priority for Spore", "");
    submit();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Invalid snapshot",
    );
    expect(container.textContent).not.toContain("Planning only —");
  });
  it("does not retain a quote when its source snapshot changes", () => {
    change("Planning pot (USD)", "50");
    submit();
    flushSync(() =>
      root.render(
        <PortfolioBudgetPlanner
          snapshotAt="2026-10-12T01:00:00.000Z"
          applications={applications}
        />,
      ),
    );
    expect(container.textContent).not.toContain("Planning only —");
    expect(container.textContent).toContain("2026-10-12T01:00:00.000Z");
  });
  it("invalidates a quote when headroom changes at the same timestamp", () => {
    change("Planning pot (USD)", "50");
    submit();
    expect(container.textContent).toContain("Planning only —");
    flushSync(() =>
      root.render(
        <PortfolioBudgetPlanner
          snapshotAt={snapshotAt}
          applications={applications.map((app, index) =>
            index === 0 ? { ...app, remainingMicros: "0" } : app,
          )}
        />,
      ),
    );
    expect(container.textContent).not.toContain("Planning only —");
    submit();
    expect(container.textContent).toContain("no displayed headroom");
  });
  it("clears stale validation errors while correcting inputs", () => {
    change("Planning pot (USD)", "bad");
    submit();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    change("Planning pot (USD)", "50");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toContain("Planning only —");
  });
  it("detects an in-place snapshot update without relying on array identity", () => {
    const mutable = applications.map((app) => ({ ...app }));
    flushSync(() =>
      root.render(
        <PortfolioBudgetPlanner
          snapshotAt={snapshotAt}
          applications={mutable}
        />,
      ),
    );
    change("Planning pot (USD)", "50");
    submit();
    expect(container.textContent).toContain("Planning only —");
    const first = mutable.at(0);
    if (!first) throw new Error("Missing test application");
    first.remainingMicros = "0";
    flushSync(() =>
      root.render(
        <PortfolioBudgetPlanner
          snapshotAt={snapshotAt}
          applications={mutable}
        />,
      ),
    );
    expect(container.textContent).not.toContain("Planning only —");
  });
  it("includes a newly configured third app without source-specific defaults", () => {
    const third = {
      applicationId: "33333333-3333-4333-8333-333333333333",
      name: "New app",
      spentMicros: "0",
      reservedMicros: "0",
      remainingMicros: "30000000",
    };
    flushSync(() =>
      root.render(
        <PortfolioBudgetPlanner
          snapshotAt={snapshotAt}
          applications={[...applications, third]}
        />,
      ),
    );
    change("Planning pot (USD)", "50");
    change("Priority for New app", "2");
    submit();
    expect(container.textContent).toContain("New app: $25 (weighted share)");
    expect(container.textContent).toContain("Spore: $12.5 (weighted share)");
    expect(container.textContent).toContain(
      "Mycologist: $12.5 (weighted share)",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("does not silently truncate an oversized portfolio or allocate an empty one", () => {
    for (const rows of [
      [],
      Array.from({ length: 101 }, (_, i) => ({
        ...applications[0]!,
        applicationId: `app-${String(i)}`,
        name: `App ${String(i)}`,
      })),
    ]) {
      flushSync(() =>
        root.render(
          <PortfolioBudgetPlanner
            snapshotAt={snapshotAt}
            applications={rows}
          />,
        ),
      );
      expect(container.querySelector("button")?.disabled).toBe(true);
      expect(container.textContent).toContain(
        "nothing is truncated or allocated",
      );
    }
  });
});
