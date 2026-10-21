import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("account-access CLI entrypoint", () => {
  it("loads the built production runtime and refuses missing database configuration without revealing arguments", () => {
    const result = spawnSync(
      process.execPath,
      [
        "scripts/account-access.mjs",
        "grant",
        "--user-id",
        "opaque-private-user-id",
        "--reason",
        "initial_admin",
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          DATABASE_URL: undefined,
          DATABASE_URL_FILE: undefined,
        },
        encoding: "utf8",
      },
    );
    expect(result.status).toBe(1);
    const output = `${result.stdout}${result.stderr}`;
    expect(output).toContain("account.access_cli_failed");
    expect(output).toContain("DATABASE_URL or DATABASE_URL_FILE is required");
    expect(result.stderr).not.toContain("opaque-private-user-id");
    expect(result.stdout).not.toContain("opaque-private-user-id");
  });
});
