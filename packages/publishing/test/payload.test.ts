import { describe, expect, it } from "vitest";
import type { Asset } from "@lantern/contracts";
import { PayloadPublisher } from "../src/index.js";

const asset = {
  id: "22222222-2222-4222-8222-222222222222",
  applicationId: "11111111-1111-4111-8111-111111111111",
  experimentId: "33333333-3333-4333-8333-333333333333",
  status: "approved",
  channel: "learn",
  format: "article",
  title: "Private Tracking & You",
  content: "Content",
  callToAction: "Try it",
  risk: "low",
  contentSha256: "0".repeat(64),
  createdAt: "2026-08-31T00:00:00.000Z",
  updatedAt: "2026-08-31T00:00:00.000Z",
} as Asset;

describe("PayloadPublisher", () => {
  it("uses Payload API-key auth and sends a stable application-scoped slug", async () => {
    let request: Request | undefined;
    const publisher = new PayloadPublisher(
      "http://127.0.0.1:3211",
      "private-api-key",
      "https://third.example.org/learn",
      "third-app",
      async (input, init) => {
        request = new Request(input, init);
        if (request.method === "GET") return Response.json({ docs: [] });
        return Response.json({
          doc: {
            id: "page-1",
            slug: "private-tracking-you-22222222",
            publishedAt: "2026-08-31T01:00:00.000Z",
          },
        });
      },
    );
    const result = await publisher.publish(asset, "publish-third-00000001");
    expect(request?.headers.get("authorization")).toBe(
      "users API-Key private-api-key",
    );
    expect(request?.headers.get("idempotency-key")).toBe(
      "publish-third-00000001",
    );
    await expect(request?.json()).resolves.toMatchObject({
      slug: "private-tracking-you-22222222",
      applicationSlug: "third-app",
      sourceAssetId: asset.id,
      _status: "published",
    });
    expect(result.canonicalUrl).toBe(
      "https://third.example.org/learn/private-tracking-you-22222222",
    );
  });

  it("reuses an existing doc on retry instead of re-POSTing", async () => {
    const methods: string[] = [];
    const publisher = new PayloadPublisher(
      "http://127.0.0.1:3211",
      "key",
      "https://third.example.org/learn",
      "third-app",
      async (input, init) => {
        const req = new Request(input, init);
        methods.push(req.method);
        return Response.json({
          docs: [{ id: 7, slug: "existing-page" }],
        });
      },
    );
    const result = await publisher.publish(asset, "publish-third-00000004");
    expect(methods).toEqual(["GET"]);
    expect(result.providerPublicationId).toBe("7");
    expect(result.canonicalUrl).toBe(
      "https://third.example.org/learn/existing-page",
    );
  });

  it("rejects a non-loopback CMS endpoint", () => {
    expect(
      () =>
        new PayloadPublisher(
          "https://cms.example.com",
          "key",
          "https://spore.example.com/learn",
          "spore",
        ),
    ).toThrow(/loopback-only/);
  });

  it("fails closed on redirects instead of following them off loopback", async () => {
    const inits: RequestInit[] = [];
    const publisher = new PayloadPublisher(
      "http://127.0.0.1:3211",
      "key",
      "https://third.example.org/learn",
      "third-app",
      async (input, init) => {
        inits.push(init ?? {});
        if (new Request(input, init).method === "GET")
          return Response.json({ docs: [] });
        return Response.json({ doc: { id: 9, slug: "redirect-safe" } });
      },
    );
    await publisher.publish(asset, "publish-third-00000005");
    expect(inits.map((init) => init.redirect)).toEqual(["error", "error"]);
  });

  it("rejects an invalid dynamic application slug", () => {
    expect(
      () =>
        new PayloadPublisher(
          "http://127.0.0.1:3211",
          "key",
          "https://third.example.org/learn",
          "Third App",
        ),
    ).toThrow();
  });

  it("reports provider HTTP failures without parsing an untrusted body", async () => {
    const publisher = new PayloadPublisher(
      "http://localhost:3211",
      "key",
      "https://third.example.org/learn",
      "third-app",
      async (input, init) => {
        if (new Request(input, init).method === "GET")
          return Response.json({ docs: [] });
        return new Response("internal details", { status: 503 });
      },
    );
    await expect(
      publisher.publish(asset, "publish-third-00000002"),
    ).rejects.toThrow("status 503");
  });

  it("uses a safe fallback slug and local publication timestamp", async () => {
    const publisher = new PayloadPublisher(
      "http://[::1]:3211",
      "key",
      "https://third.example.org/learn",
      "third-app",
      async (input, init) => {
        if (new Request(input, init).method === "GET")
          return Response.json({ docs: [] });
        const body = JSON.parse(String(init?.body)) as { slug: string };
        expect(body.slug).toBe(`article-${asset.id.slice(0, 8)}`);
        return Response.json({ doc: { id: 42, slug: "/fallback" } });
      },
    );
    const result = await publisher.publish(
      { ...asset, title: "✨" },
      "publish-third-00000003",
    );
    expect(result.providerPublicationId).toBe("42");
    expect(result.canonicalUrl).toBe(
      "https://third.example.org/learn/fallback",
    );
    expect(Date.parse(result.publishedAt)).not.toBeNaN();
  });
});
