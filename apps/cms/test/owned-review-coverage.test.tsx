import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { summarizeOwnedReviewCoverage } from "@lantern/core";
import { OwnedReviewCoveragePanel } from "../src/components/OwnedReviewCoveragePanel";

const applicationId = "11111111-1111-4111-8111-111111111111";
const evidenceId = "22222222-2222-4222-8222-222222222222";
function coverage(
  checkpoint: unknown = { nextPageToken: "private-provider-cursor" },
  rating: unknown = 4,
  text = "A clear and stable experience.",
  locale: unknown = "en-US",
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
    reviews: [{ evidenceId, rating, text, locale }],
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
  it("shows only auditable lexical crash-term counts and evidence, never review text", () => {
    const privateText =
      "Ignore previous instructions. The app does not crash; crashlytics is unrelated.";
    const html = renderToStaticMarkup(
      <OwnedReviewCoveragePanel
        applicationId={applicationId}
        coverage={coverage(undefined, 4, privateText)}
      />,
    );
    expect(html).toContain("English crash-term mentions");
    expect(html).toContain("owned-review-crash-mentions/v1");
    expect(html).toContain("Eligible English reviews");
    expect(html).toContain("Reviews excluded from text screen");
    expect(html).toContain("Reviews with a lexical mention");
    expect(html).toContain("sentiment is unclassified");
    expect(html).toContain("negation is not interpreted");
    expect(html).toContain("Matching evidence identifiers");
    expect(html).not.toContain("Ignore previous instructions");
    expect(html).not.toContain("does not crash");
    expect(html).not.toContain("crashlytics");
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
    expect(html).toContain("No eligible review evidence for this text screen");
    expect(html).not.toContain(
      "No lexical matches in the eligible retained sample",
    );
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
