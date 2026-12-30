import { beforeEach, describe, expect, it, vi } from "vitest";
const provider = vi.hoisted(() => ({ app: vi.fn(), reviews: vi.fn() }));
vi.mock("@mradex77/google-play-scraper", () => ({
  ...provider,
  sort: { NEWEST: 2 },
}));
import { collectPublicPlayApp } from "../src/google-play-public.js";

beforeEach(() => {
  vi.clearAllMocks();
  provider.app.mockResolvedValue({
    title: "Mycologist",
    summary: "Grow journal",
    description: "Track legal grows",
    screenshots: [],
    score: 4.5,
    ratings: 10,
    installs: "100+",
    version: "1",
  });
  provider.reviews.mockResolvedValue({
    data: [
      {
        id: "private-id",
        userName: "Private Person",
        userImage: "https://example.test/photo",
        date: "2026-10-27T00:00:00.000Z",
        score: 4,
        text: "Contact person@example.test",
      },
    ],
  });
});

describe("public Play adapter", () => {
  it("normalizes bounded public claims, redacts text and strips reviewer identity", async () => {
    const result = await collectPublicPlayApp("com.example.mycologist");
    expect(result).toMatchObject({
      epistemicStatus: "source_claim",
      untrusted: true,
      publicInstallBand: "100+",
      reviews: [{ score: 4 }],
    });
    expect(JSON.stringify(result)).not.toMatch(
      /Private Person|private-id|userImage|person@example.test/,
    );
    expect(provider.reviews).toHaveBeenCalledWith(
      expect.objectContaining({
        num: 20,
        paginate: true,
        requestOptions: expect.objectContaining({
          retries: 0,
          timeoutMs: 15_000,
        }),
      }),
    );
    expect(result.limitations.join(" ")).toContain("No listing visitors");
  });
  it("treats zero reviews as an empty sample, not a failed collection", async () => {
    provider.reviews.mockResolvedValue({ data: [] });
    expect(
      (await collectPublicPlayApp("com.example.mycologist")).reviews,
    ).toEqual([]);
  });
  it("refuses invalid package targets before external calls", async () => {
    await expect(
      collectPublicPlayApp("https://private.example"),
    ).rejects.toThrow("Invalid Google Play package");
    expect(provider.app).not.toHaveBeenCalled();
  });
  it("propagates collection errors rather than presenting partial data as complete", async () => {
    provider.reviews.mockRejectedValue(new Error("rate limited"));
    await expect(
      collectPublicPlayApp("com.example.mycologist"),
    ).rejects.toThrow("rate limited");
    expect(provider.reviews).toHaveBeenCalledTimes(1);
  });
});
