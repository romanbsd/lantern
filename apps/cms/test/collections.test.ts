import { describe, expect, it } from "vitest";
import type { CollectionConfig, Field } from "payload";
import { createPayloadCollections } from "../src/collections";

function collection(slug: string): CollectionConfig {
  const value = createPayloadCollections("/tmp/lantern-test-media").find(
    (candidate) => candidate.slug === slug,
  );
  if (!value) throw new Error(`Missing collection ${slug}`);
  return value;
}

function field(config: CollectionConfig, name: string): Field {
  const value = config.fields.find(
    (candidate) => "name" in candidate && candidate.name === name,
  );
  if (!value) throw new Error(`Missing field ${name}`);
  return value;
}

describe("Payload content collections", () => {
  it("provides authenticated image media with immutable deletion policy", () => {
    const media = collection("media");
    expect(media.upload).toMatchObject({
      staticDir: "/tmp/lantern-test-media",
      mimeTypes: ["image/*"],
    });
    expect(field(media, "lanternMediaKey")).toMatchObject({
      type: "text",
      required: true,
      unique: true,
    });
    expect(media.access?.delete?.({} as never)).toBe(false);
  });

  it("stores locale, SEO, media, and Lantern reconciliation identity on drafts", () => {
    const pages = collection("learn-pages");
    expect(pages.versions).toMatchObject({ drafts: true, maxPerDoc: 50 });
    for (const name of [
      "locale",
      "excerpt",
      "seo",
      "media",
      "sourceAssetId",
      "sourceApplicationId",
      "lanternDocumentKey",
      "lanternContentSha256",
      "lanternLastActionKey",
      "archivedAt",
    ]) {
      expect(field(pages, name)).toBeDefined();
    }
    expect(field(pages, "lanternDocumentKey")).toMatchObject({
      required: true,
      unique: true,
      index: true,
    });
    expect(field(pages, "sourceAssetId")).not.toHaveProperty("unique", true);
  });

  it("exposes only non-archived published pages to anonymous readers", () => {
    const pages = collection("learn-pages");
    const access = pages.access?.read;
    if (typeof access !== "function") throw new Error("Read access is missing");
    expect(access({ req: { user: null } } as never)).toEqual({
      and: [
        { _status: { equals: "published" } },
        { archivedAt: { exists: false } },
      ],
    });
    expect(access({ req: { user: { id: "operator" } } } as never)).toBe(true);
  });
});
