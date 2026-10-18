import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import LearnPagePreview from "../src/app/(site)/preview/learn/[applicationSlug]/[locale]/[slug]/page";

const { auth, find } = vi.hoisted(() => ({ auth: vi.fn(), find: vi.fn() }));
vi.mock("next/headers", () => ({ headers: () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
}));
vi.mock("payload", () => ({ getPayload: async () => ({ auth, find }) }));
vi.mock("../payload.config.ts", () => ({ default: {} }));
const params = { applicationSlug: "mycologist", locale: "en", slug: "guide" };
const page = {
  title: "Draft <title>",
  content: "Draft <content>",
  excerpt: "Draft excerpt",
};
beforeEach(() => {
  auth.mockReset().mockResolvedValue({ user: { id: "operator" } });
  find.mockReset();
});

describe("authenticated learn draft preview", () => {
  it.each([undefined, null, "incomplete"])(
    "renders a draft with absent or malformed SEO (%s)",
    async (seo) => {
      find.mockResolvedValue({ docs: [{ ...page, seo }] });
      const html = renderToStaticMarkup(
        await LearnPagePreview({ params: Promise.resolve(params) }),
      );
      expect(html).toContain("Draft &lt;title&gt;");
      expect(html).toContain("Draft &lt;content&gt;");
      expect(html.match(/<dd><\/dd>/g)).toHaveLength(3);
      expect(html).not.toContain("[object Object]");
      expect(find).toHaveBeenCalledWith(
        expect.objectContaining({
          draft: true,
          where: {
            and: [
              { applicationSlug: { equals: "mycologist" } },
              { locale: { equals: "en" } },
              { slug: { equals: "guide" } },
              { archivedAt: { exists: false } },
            ],
          },
        }),
      );
    },
  );

  it("renders provided SEO text, escaping markup and ignoring non-text values", async () => {
    find.mockResolvedValue({
      docs: [
        {
          ...page,
          seo: {
            title: "<SEO>",
            description: { unexpected: true },
            canonicalPath: "/learn/guide",
          },
        },
      ],
    });
    const html = renderToStaticMarkup(
      await LearnPagePreview({ params: Promise.resolve(params) }),
    );
    expect(html).toContain("&lt;SEO&gt;");
    expect(html).toContain("/learn/guide");
    expect(html).not.toContain("[object Object]");
  });

  it("refuses unauthenticated preview before reading drafts", async () => {
    auth.mockResolvedValue({ user: null });
    await expect(
      LearnPagePreview({ params: Promise.resolve(params) }),
    ).rejects.toThrow("not found");
    expect(find).not.toHaveBeenCalled();
  });
});
