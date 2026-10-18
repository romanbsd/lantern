import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { summarizeOwnedReviewCoverage } from "@lantern/core";
import { OwnedReviewCoveragePanel } from "../src/components/OwnedReviewCoveragePanel";

const applicationId = "11111111-1111-4111-8111-111111111111";
const evidenceId = "22222222-2222-4222-8222-222222222222";
function coverage(
  checkpoint: unknown = { nextPageToken: "private-provider-cursor" },
  rating: unknown = 4,
) {
  return summarizeOwnedReviewCoverage({
    applicationId,
    externalAppId: "com.example.spore",
    now: new Date("2026-10-18T00:00:00Z"),
    source: {
      connectionId: "33333333-3333-4333-8333-333333333333",
      name: "Official <Play>",
      usable: true,
      cursorStatus: "healthy",
      checkpoint,
      lastAttemptAt: "2026-10-18T00:00:00Z",
      lastSuccessAt: "2026-10-18T00:00:00Z",
      freshUntil: "2026-10-19T00:00:00Z",
    },
    reviews: [{ evidenceId, rating }],
  });
}
describe("owned-review listing panel", () => {
  it.each([
    [{ nextPageToken: null }, "provider page end"],
    [{}, "unknown"],
  ])(
    "labels the retained cursor without claiming historical completeness",
    (checkpoint, description) => {
      const html = renderToStaticMarkup(
        <OwnedReviewCoveragePanel
          applicationId={applicationId}
          coverage={coverage(checkpoint)}
        />,
      );
      expect(html).toContain(String(description));
      expect(html).toContain("not proof of complete historical coverage");
    },
  );
  it("shows an unrated observation without inventing a zero mean", () => {
    const html = renderToStaticMarkup(
      <OwnedReviewCoveragePanel
        applicationId={applicationId}
        coverage={coverage({ nextPageToken: null }, null)}
      />,
    );
    expect(html).toContain("Not available");
    expect(html).toContain("Observations without a rating");
    expect(html).not.toContain("0.00 / 5");
  });
  it("shows observed scores and evidence with partial coverage, not a lifetime rating or provider secrets", () => {
    const html = renderToStaticMarkup(
      <OwnedReviewCoveragePanel
        applicationId={applicationId}
        coverage={coverage()}
      />,
    );
    expect(html).toContain("4.00 / 5");
    expect(html).toContain("Observed count");
    expect(html).toContain(evidenceId);
    expect(html).toContain("partial");
    expect(html).toContain("pending provider pages");
    expect(html).toContain("not a lifetime store rating");
    expect(html).toContain("Apple reviews are not supported");
    expect(html).toContain("Official &lt;Play&gt;");
    expect(html).toContain(`href="/applications/${applicationId}/measurement"`);
    expect(html).not.toContain("private-provider-cursor");
  });
  it("does not turn unavailable data into a zero rating", () => {
    const empty = summarizeOwnedReviewCoverage({
      applicationId,
      externalAppId: null,
      now: new Date("2026-10-18T00:00:00Z"),
      source: null,
      reviews: [],
    });
    const html = renderToStaticMarkup(
      <OwnedReviewCoveragePanel
        applicationId={applicationId}
        coverage={empty}
      />,
    );
    expect(html).toContain("unavailable");
    expect(html).toContain("not evidence of zero store reviews");
    expect(html).not.toContain("0.00 / 5");
  });
  it("refuses foreign-application evidence", () => {
    expect(() =>
      renderToStaticMarkup(
        <OwnedReviewCoveragePanel
          applicationId="foreign-app"
          coverage={coverage()}
        />,
      ),
    ).toThrow("scope mismatch");
  });
});
