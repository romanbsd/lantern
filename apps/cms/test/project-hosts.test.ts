import { describe, expect, it } from "vitest";
import { projectSlugForHost } from "../src/project-hosts.js";

describe("projectSlugForHost", () => {
  it("resolves a dynamically configured third application", () => {
    expect(
      projectSlugForHost("third.example.com:443", {
        LANTERN_PUBLIC_HOSTS_JSON: JSON.stringify({
          "third.example.com": "third-app",
        }),
      }),
    ).toBe("third-app");
  });

  it("rejects malformed host mappings instead of widening routing", () => {
    expect(() =>
      projectSlugForHost("third.example.com", {
        LANTERN_PUBLIC_HOSTS_JSON: JSON.stringify({
          "third.example.com": "../../another-app",
        }),
      }),
    ).toThrow(/invalid host or project slug/);
  });

  it("normalizes host casing and strips a development port", () => {
    expect(
      projectSlugForHost("THIRD.EXAMPLE.ORG:3211", {
        LANTERN_PUBLIC_HOSTS_JSON: '{"third.example.org":"third-application"}',
      }),
    ).toBe("third-application");
  });

  it("supports legacy deployment variables and absent hosts", () => {
    const environment = {
      SPORE_PUBLIC_HOST: "legacy-spore.example.org",
    };
    expect(projectSlugForHost("legacy-spore.example.org", environment)).toBe(
      "spore",
    );
    expect(
      projectSlugForHost("unknown.example.org", environment),
    ).toBeUndefined();
    expect(projectSlugForHost(null, environment)).toBeUndefined();
  });

  it("rejects non-object and malformed JSON mappings", () => {
    expect(() =>
      projectSlugForHost("third.example.org", {
        LANTERN_PUBLIC_HOSTS_JSON: "[]",
      }),
    ).toThrow(/JSON object/);
    expect(() =>
      projectSlugForHost("third.example.org", {
        LANTERN_PUBLIC_HOSTS_JSON: "not-json",
      }),
    ).toThrow(SyntaxError);
  });
});
