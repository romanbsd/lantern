import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  SecretResolutionError,
  materializeSecretEnvironment,
  resolveSecret,
} from "../src/index.js";

const directories: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

function secretFile(content: string, mode = 0o600): string {
  const directory = join(tmpdir(), `lantern-secret-${randomUUID()}`);
  mkdirSync(directory, { mode: 0o700 });
  directories.push(directory);
  const path = join(directory, "value");
  writeFileSync(path, content, { mode });
  chmodSync(path, mode);
  return path;
}

describe("secret resolution", () => {
  it("resolves environment values without exposing them to JSON or inspection", () => {
    const secret = resolveSecret(
      { SERVICE_TOKEN: "super-secret-value" },
      { name: "SERVICE_TOKEN" },
    );
    expect(secret.reveal()).toBe("super-secret-value");
    expect(JSON.stringify(secret)).not.toContain("super-secret-value");
    expect(inspect(secret)).not.toContain("super-secret-value");
    expect(secret).toMatchObject({ source: "environment", sourcePath: null });
  });

  it("preserves the exact non-blank environment value", () => {
    expect(
      resolveSecret(
        { SERVICE_TOKEN: "  exact secret  " },
        { name: "SERVICE_TOKEN" },
      ).reveal(),
    ).toBe("  exact secret  ");
  });

  it("reads a private file, removes one mount newline, and materializes a copy", () => {
    const path = secretFile("file-secret\n");
    const environment = { SERVICE_TOKEN_FILE: path, UNRELATED: "kept" };
    const secret = resolveSecret(environment, { name: "SERVICE_TOKEN" });
    expect(secret.reveal()).toBe("file-secret");
    expect(secret).toMatchObject({ source: "file", sourcePath: path });
    expect(
      materializeSecretEnvironment(environment, [{ name: "SERVICE_TOKEN" }]),
    ).toEqual({
      SERVICE_TOKEN: "file-secret",
      UNRELATED: "kept",
    });
    expect(environment).toEqual({
      SERVICE_TOKEN_FILE: path,
      UNRELATED: "kept",
    });
  });

  it("removes a CRLF mount newline without trimming intentional whitespace", () => {
    const path = secretFile("  file-secret  \r\n");
    expect(
      resolveSecret(
        { SERVICE_TOKEN_FILE: path },
        { name: "SERVICE_TOKEN" },
      ).reveal(),
    ).toBe("  file-secret  ");
  });

  it.each([
    [{}, "missing", undefined],
    [
      {
        SERVICE_TOKEN: "ambiguous-secret-marker",
        SERVICE_TOKEN_FILE: "/unused",
      },
      "ambiguous_source",
      "ambiguous-secret-marker",
    ],
    [
      { SERVICE_TOKEN_FILE: "/does/not/exist" },
      "invalid_file",
      "/does/not/exist",
    ],
    [
      { SERVICE_TOKEN: "too-short-secret" },
      "invalid_value",
      "too-short-secret",
    ],
  ] as const)(
    "fails closed with safe diagnostics for %j",
    (environment, code, secretValue) => {
      let error: unknown;
      try {
        resolveSecret(environment, { name: "SERVICE_TOKEN", minLength: 32 });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(SecretResolutionError);
      expect(error).toMatchObject({ secretName: "SERVICE_TOKEN", code });
      if (secretValue) expect(JSON.stringify(error)).not.toContain(secretValue);
    },
  );

  it.runIf(process.platform !== "win32")(
    "rejects group-readable secret files",
    () => {
      const path = secretFile("private-secret", 0o640);
      expect(() =>
        resolveSecret({ SERVICE_TOKEN_FILE: path }, { name: "SERVICE_TOKEN" }),
      ).toThrow(/must not grant group or world permissions/);
    },
  );

  it("rejects directories, oversized files, and NUL content without serializing content", () => {
    const directory = join(
      tmpdir(),
      `lantern-secret-directory-${randomUUID()}`,
    );
    mkdirSync(directory, { mode: 0o700 });
    directories.push(directory);
    expect(() =>
      resolveSecret(
        { SERVICE_TOKEN_FILE: directory },
        { name: "SERVICE_TOKEN" },
      ),
    ).toThrow(/regular file/);

    const oversized = secretFile("secret-content-marker");
    expect(() =>
      resolveSecret(
        { SERVICE_TOKEN_FILE: oversized },
        { name: "SERVICE_TOKEN", maxBytes: 4 },
      ),
    ).toThrow(/exceeds 4 bytes/);

    let error: unknown;
    try {
      resolveSecret(
        { SERVICE_TOKEN: "secret\0content-marker" },
        { name: "SERVICE_TOKEN" },
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SecretResolutionError);
    expect(JSON.stringify(error)).not.toContain("content-marker");
  });

  it("supports explicitly optional secrets", () => {
    expect(
      resolveSecret({}, { name: "OPTIONAL", required: false }),
    ).toBeUndefined();
  });
});
