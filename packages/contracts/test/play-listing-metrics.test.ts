import { describe, expect, it } from "vitest";
import {
  PayloadOperatorCommandSchema,
  PlayListingCsvImportInputSchema,
  PlayListingCsvReceiptSchema,
} from "../src/index.js";
const input = {
  csv: "Date\n",
  requestId: "33333333-3333-4333-8333-333333333333",
  expectedPackageName: "org.example.app",
  previewSha256: "a".repeat(64),
  scopeConfirmed: true,
};
describe("Play listing CSV command contracts", () => {
  it("requires exact confirmation, scope digest and stable logical request", () => {
    expect(PlayListingCsvImportInputSchema.parse(input)).toEqual(input);
    for (const changed of [
      { scopeConfirmed: false },
      { previewSha256: "bad" },
      { requestId: "" },
      { expectedPackageName: "" },
      { extra: true },
    ])
      expect(
        PlayListingCsvImportInputSchema.safeParse({ ...input, ...changed })
          .success,
      ).toBe(false);
  });
  it("supports scoped preview/import without accepting arbitrary command fields", () => {
    const applicationId = "22222222-2222-4222-8222-222222222222";
    expect(
      PayloadOperatorCommandSchema.parse({
        type: "play_listing_csv.import",
        applicationId,
        input,
      }).type,
    ).toBe("play_listing_csv.import");
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "play_listing_csv.preview",
        input: { csv: "x" },
      }).success,
    ).toBe(false);
    expect(
      PlayListingCsvReceiptSchema.safeParse({ replayed: true }).success,
    ).toBe(false);
  });
});

it("keeps metric IDs in lockstep with their catalog and enforces UTF-8 bytes", async () => {
  const {
    playListingMetrics,
    PlayListingMetricSchema,
    PlayListingCsvPreviewInputSchema,
  } = await import("../src/index.js");
  expect(PlayListingMetricSchema.options).toEqual(
    Object.keys(playListingMetrics),
  );
  expect(
    PlayListingCsvPreviewInputSchema.safeParse({ csv: "界".repeat(60000) })
      .success,
  ).toBe(false);
  expect(
    PlayListingCsvImportInputSchema.safeParse({
      ...input,
      expectedPackageName: "a".repeat(300),
    }).success,
  ).toBe(true);
});
