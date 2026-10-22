import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const eslint = new ESLint({ cwd: root });

describe("CMS typed lint coverage", () => {
  it("selects every authored source file, not generated types or migrations", async () => {
    const paths = readdirSync(resolve(root, "apps/cms/src"), {
      recursive: true,
      encoding: "utf8",
    })
      .filter((path) => /\.(ts|tsx)$/.test(path))
      .map((path) => `apps/cms/src/${path}`);
    const authored = paths.filter(
      (path) =>
        !path.endsWith("/payload-types.ts") && !path.includes("/migrations/"),
    );
    expect(authored.length).toBeGreaterThan(0);
    for (const path of authored) {
      expect(await eslint.isPathIgnored(resolve(root, path)), path).toBe(false);
    }
    expect(
      await eslint.isPathIgnored(
        resolve(root, "apps/cms/src/payload-types.ts"),
      ),
    ).toBe(true);
    expect(
      await eslint.isPathIgnored(
        resolve(root, "apps/cms/src/migrations/generated.ts"),
      ),
    ).toBe(true);
  });

  it("executes typed JSX rules and refuses an unhandled async React callback", async () => {
    const [result] = await eslint.lintText(
      "const handler = async () => { await Promise.resolve(); }; export const form = <form onSubmit={handler} />;",
      { filePath: resolve(root, "apps/cms/src/operator-ui/field-diff.tsx") },
    );
    expect(result).toBeDefined();
    expect(result?.messages.some((message) => message.fatal)).toBe(false);
    expect(
      result?.messages.some(
        (message) =>
          message.ruleId === "@typescript-eslint/no-misused-promises",
      ),
    ).toBe(true);
    expect(result?.warningCount).toBe(0);
    // A cold Payload/Next TypeScript program can exceed the ordinary unit-test
    // timeout. This checks rule execution, not typechecker startup latency.
  }, 60_000);
});
