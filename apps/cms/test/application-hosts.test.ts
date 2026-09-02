import { describe, expect, it } from "vitest";
import { applicationSlugForHost } from "../src/application-hosts.js";

describe("applicationSlugForHost", () => {
  it("resolves a dynamically configured third application", () => {
    expect(
      applicationSlugForHost("third.example.com:443", {
        LANTERN_PUBLIC_HOSTS_JSON: JSON.stringify({
          "third.example.com": "third-app",
        }),
      }),
    ).toBe("third-app");
  });

  it("rejects malformed host mappings instead of widening routing", () => {
    expect(() =>
      applicationSlugForHost("third.example.com", {
        LANTERN_PUBLIC_HOSTS_JSON: JSON.stringify({
          "third.example.com": "../../another-app",
        }),
      }),
    ).toThrow(/invalid host or application slug/);
  });

  it("normalizes host casing and strips a development port", () => {
    expect(
      applicationSlugForHost("THIRD.EXAMPLE.ORG:3211", {
        LANTERN_PUBLIC_HOSTS_JSON: '{"third.example.org":"third-application"}',
      }),
    ).toBe("third-application");
  });

  it("does not hard-code bootstrap applications", () => {
    expect(
      applicationSlugForHost("spore.example.org", {
        SPORE_PUBLIC_HOST: "spore.example.org",
      }),
    ).toBeUndefined();
    expect(applicationSlugForHost(null, {})).toBeUndefined();
  });

  it("rejects non-object and malformed JSON mappings", () => {
    expect(() =>
      applicationSlugForHost("third.example.org", {
        LANTERN_PUBLIC_HOSTS_JSON: "[]",
      }),
    ).toThrow(/JSON object/);
    expect(() =>
      applicationSlugForHost("third.example.org", {
        LANTERN_PUBLIC_HOSTS_JSON: "not-json",
      }),
    ).toThrow(SyntaxError);
  });
});
