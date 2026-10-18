import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FieldDiff } from "../src/operator-ui/field-diff";
import { formText } from "../src/operator-ui/form-text";
import { readinessIssueMessage } from "../src/operator-ui/readiness-issue-message";

describe("typed operator UI values", () => {
  it.each([
    null,
    undefined,
    "error",
    {},
    { message: null },
    { message: { detail: "not text" } },
  ])("does not coerce an untrusted readiness message: %j", (value) => {
    expect(readinessIssueMessage(value)).toBe("");
  });
  it("preserves the exact readiness message text", () => {
    expect(readinessIssueMessage({ message: "  Requires binding  " })).toBe(
      "  Requires binding  ",
    );
  });
  it("renders nested diff values, empty arrays, null and missing fields without object coercion", () => {
    const html = renderToStaticMarkup(
      <FieldDiff
        entries={[
          {
            type: "CHANGE",
            path: ["nested"],
            oldValue: { count: 2, flags: [true, null] },
            value: { title: "<draft>", tags: [] },
          },
          { type: "CREATE", path: ["new"], value: "added" },
        ]}
      />,
    );
    expect(html).toContain("count");
    expect(html).toContain(">2</span>");
    expect(html).toContain(">true</span>");
    expect(html).toContain(">null</span>");
    expect(html).toContain("&lt;draft&gt;");
    expect(html).toContain(">[]</span>");
    expect(html).toContain("not present");
    expect(html).toContain("added");
    expect(html).not.toContain("[object Object]");
  });

  it("reads policy text verbatim and does not coerce a file into an audit reason", () => {
    const data = new FormData();
    data.set("reason", "  exact reason  ");
    data.set("upload", new Blob(["not policy text"]), "policy.txt");
    expect(formText(data, "reason")).toBe("  exact reason  ");
    expect(formText(data, "missing")).toBe("");
    expect(formText(data, "upload")).toBe("");
  });
});
