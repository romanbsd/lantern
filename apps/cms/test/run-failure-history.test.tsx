import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { RunFailureHistoryPanel } from "../src/components/RunFailureHistoryPanel.js";

it("labels audit history honestly with the actual timestamp and a scoped failure link", () => {
  const html = renderToStaticMarkup(
    <RunFailureHistoryPanel
      records={[
        {
          applicationId: "app-a",
          applicationName: "Mycologist",
          count: 2,
          lastFailedAt: "2026-10-26T08:00:00.000Z",
          lastFailedRunId: "run-a",
        },
      ]}
    />,
  );
  expect(html).toContain("Recorded run failures (2)");
  expect(html).toContain("not the current mission status");
  expect(html).toContain("not been deleted or marked resolved");
  expect(html).toContain('href="/applications/app-a/runs/run-a"');
  expect(html).toContain('dateTime="2026-10-26T08:00:00.000Z"');
  const unknown = renderToStaticMarkup(
    <RunFailureHistoryPanel
      records={[
        {
          applicationId: "app-a",
          applicationName: "Mycologist",
          count: 1,
          lastFailedAt: null,
          lastFailedRunId: null,
        },
      ]}
    />,
  );
  expect(unknown).toContain("timestamp unavailable");
  expect(unknown).not.toContain("Inspect latest failure");
  expect(renderToStaticMarkup(<RunFailureHistoryPanel records={[]} />)).toBe(
    "",
  );
});
