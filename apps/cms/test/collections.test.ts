import { describe, expect, it } from "vitest";
import type { CollectionConfig, Field } from "payload";
import { createPayloadCollections } from "../src/collections";
import {
  generateExpiredPayloadCookie,
  generatePayloadCookie,
} from "payload/shared";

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
  it("remembers staff with a persistent revocable seven-day session", () => {
    const users = collection("users");
    expect(users.auth).toMatchObject({
      useAPIKey: true,
      useSessions: true,
      tokenExpiration: 604800,
    });
    const auth = {
      ...(users.auth as object),
      cookies: { sameSite: "Lax" as const, secure: false },
    } as Parameters<typeof generatePayloadCookie>[0]["collectionAuthConfig"];
    const before = Date.now();
    const cookie = generatePayloadCookie({
      collectionAuthConfig: auth,
      cookiePrefix: "payload",
      token: "fixture-only-token",
    });
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("SameSite=Lax");
    const expires = new Date(
      /Expires=([^;]+)/.exec(cookie)?.[1] ?? "",
    ).getTime();
    expect(expires).toBeGreaterThanOrEqual(before + 604800000 - 1000);
    expect(expires).toBeLessThanOrEqual(Date.now() + 604800000);
    const logoutCookie = generateExpiredPayloadCookie({
      collectionAuthConfig: auth,
      cookiePrefix: "payload",
    });
    expect(logoutCookie).toMatch(/^payload-token=;/);
    expect(
      new Date(/Expires=([^;]+)/.exec(logoutCookie)?.[1] ?? "").getTime(),
    ).toBeLessThan(Date.now());
    for (const action of ["create", "read", "update", "delete"] as const) {
      expect(users.access?.[action]?.({ req: {} } as never)).toBe(false);
      expect(
        users.access?.[action]?.({ req: { user: { id: "staff" } } } as never),
      ).toBe(true);
    }
  });

  it.each([3600, 86400, 2592000])(
    "accepts a bounded staff lifetime of %i seconds",
    (ttl) => {
      expect(
        createPayloadCollections("/tmp/media", ttl)[0]?.auth,
      ).toMatchObject({
        tokenExpiration: ttl,
        useSessions: true,
      });
    },
  );

  it.each([0, 3599, 2592001, 3600.5, NaN, Infinity])(
    "refuses invalid staff lifetime %s",
    (ttl) => {
      expect(() => createPayloadCollections("/tmp/media", ttl)).toThrow(
        "LANTERN_STAFF_SESSION_TTL_SECONDS must be an integer between 3600 and 2592000",
      );
    },
  );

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
