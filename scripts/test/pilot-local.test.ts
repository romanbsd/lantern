import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const worktreeRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const cli = path.join(worktreeRoot, "scripts/pilot-local.mjs");
const templatePath = path.join(worktreeRoot, ".env.compose.example");
const tempDirectory = async () =>
  mkdtemp(path.join(os.tmpdir(), "lantern-pilot-local-"));
const run = (
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", ...options });

describe("pilot-local secure config CLI", () => {
  it("initializes independent secrets with owner-only mode and refuses overwrite", async () => {
    const cwd = await tempDirectory();
    const first = run(["init", "--config", ".env.local"], {
      cwd,
      env: { ...process.env, OPENAI_API_KEY: "" },
    });
    expect(first.status).toBe(0);
    expect(first.stdout).not.toMatch(/replace-with|OPENAI_API_KEY/);
    expect(first.stdout).toContain('"openAiKeyPresent":false');

    const contents = await readFile(path.join(cwd, ".env.local"), "utf8");
    const values = Object.fromEntries(
      contents
        .split(/\r?\n/)
        .filter((line) => /^[A-Z0-9_]+=/.test(line))
        .map((line) => {
          const splitAt = line.indexOf("=");
          return [line.slice(0, splitAt), line.slice(splitAt + 1)];
        }),
    );
    const secrets = [
      "LANTERN_MIGRATOR_DB_PASSWORD",
      "LANTERN_API_DB_PASSWORD",
      "LANTERN_WORKER_DB_PASSWORD",
      "LANTERN_DASHBOARD_DB_PASSWORD",
      "PAYLOAD_DB_PASSWORD",
      "BETTER_AUTH_SECRET",
      "PAYLOAD_SECRET",
      "LANTERN_CMS_COMMAND_SECRET",
      "LANTERN_OPENSOUL_SIGNING_SECRET",
    ];
    expect(new Set(secrets.map((name) => values[name])).size).toBe(
      secrets.length,
    );
    expect(values.LANTERN_HTTP_PORT).toBe("8080");
    expect(values.LANTERN_PUBLIC_URL).toBe("http://localhost:8080");
    expect(values.PAYLOAD_SERVER_URL).toBe("http://localhost:8080");
    expect(values.LANTERN_SIGNUP_ENABLED).toBe("false");
    expect((await stat(path.join(cwd, ".env.local"))).mode & 0o777).toBe(0o600);

    await writeFile(path.join(cwd, ".env.local"), "preserve-me");
    const second = run(["init", "--config", ".env.local"], { cwd });
    expect(second.status).toBe(2);
    expect(second.stderr).toContain("ENV_ALREADY_EXISTS");
    expect(await readFile(path.join(cwd, ".env.local"), "utf8")).toBe(
      "preserve-me",
    );
  });

  it("imports only OPENAI_API_KEY from an explicit source file and keeps it off stdout", async () => {
    const cwd = await tempDirectory();
    const key = "sk-test-12345";
    await writeFile(
      path.join(cwd, "source.env"),
      `OPENAI_API_KEY=${key}\nLANTERN_API_DB_PASSWORD=must-not-copy\nOTHER_SECRET=also-private\n`,
    );
    const result = run(
      ["init", "--config", ".env.local", "--source-env", "source.env"],
      { cwd, env: { ...process.env, OPENAI_API_KEY: "" } },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain(key);
    expect(result.stdout).not.toContain("must-not-copy");
    expect(result.stdout).not.toContain("also-private");
    const contents = await readFile(path.join(cwd, ".env.local"), "utf8");
    expect(contents).toContain(`OPENAI_API_KEY=${key}`);
    expect(contents).not.toContain("must-not-copy");
    expect(contents).not.toContain("also-private");
  });

  it.each(["sk-test$injected", "sk-test'apostrophe", '"sk-test\nnewline"'])(
    "rejects Compose unsafe source keys without printing the value",
    async (key) => {
      const cwd = await tempDirectory();
      await writeFile(
        path.join(cwd, "source.env"),
        `OPENAI_API_KEY=${JSON.stringify(key)}\n`,
      );
      const result = run(
        ["init", "--config", ".env.local", "--source-env", "source.env"],
        { cwd, env: { ...process.env, OPENAI_API_KEY: "" } },
      );
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("OPENAI_API_KEY_UNSAFE");
      expect(result.stderr).not.toContain(key);
    },
  );

  it("returns sanitized blockers for malformed, unsafe and unreviewed config", async () => {
    const cwd = await tempDirectory();
    const malformed = path.join(cwd, "bad.env");
    await writeFile(malformed, "NOT AN ENV LINE\n");
    const broken = run(["doctor", "--config", malformed]);
    expect(broken.status).toBe(2);
    expect(broken.stdout).toContain('"reason":"ENV_MALFORMED"');
    expect(broken.stdout).not.toContain("NOT AN ENV LINE");

    const template = await readFile(templatePath, "utf8");
    const candidate = template
      .replace(
        /^LANTERN_MIGRATOR_DB_PASSWORD=.*$/m,
        `LANTERN_MIGRATOR_DB_PASSWORD=${"a".repeat(40)}`,
      )
      .replace(
        /^LANTERN_API_DB_PASSWORD=.*$/m,
        `LANTERN_API_DB_PASSWORD=${"b".repeat(40)}`,
      )
      .replace(
        /^LANTERN_WORKER_DB_PASSWORD=.*$/m,
        `LANTERN_WORKER_DB_PASSWORD=${"c".repeat(40)}`,
      )
      .replace(
        /^LANTERN_DASHBOARD_DB_PASSWORD=.*$/m,
        `LANTERN_DASHBOARD_DB_PASSWORD=${"d".repeat(40)}`,
      )
      .replace(
        /^PAYLOAD_DB_PASSWORD=.*$/m,
        `PAYLOAD_DB_PASSWORD=${"e".repeat(40)}`,
      )
      .replace(
        /^BETTER_AUTH_SECRET=.*$/m,
        `BETTER_AUTH_SECRET=${"f".repeat(40)}`,
      )
      .replace(/^PAYLOAD_SECRET=.*$/m, `PAYLOAD_SECRET=${"g".repeat(40)}`)
      .replace(
        /^LANTERN_CMS_COMMAND_SECRET=.*$/m,
        `LANTERN_CMS_COMMAND_SECRET=${"h".repeat(40)}`,
      )
      .replace(
        /^LANTERN_OPENSOUL_SIGNING_SECRET=.*$/m,
        `LANTERN_OPENSOUL_SIGNING_SECRET=${"i".repeat(40)}`,
      )
      .replace(
        /^LANTERN_PUBLIC_URL=.*$/m,
        "LANTERN_PUBLIC_URL=http://localhost:8080",
      )
      .replace(
        /^PAYLOAD_SERVER_URL=.*$/m,
        "PAYLOAD_SERVER_URL=http://localhost:8080",
      )
      .replace(/^OPENAI_API_KEY=.*$/m, "OPENAI_API_KEY=sk-test-12345")
      .replace(
        /^LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS=.*$/m,
        "LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS=1",
      )
      .replace(
        /^LANTERN_PUBLIC_URL=.*$/m,
        "LANTERN_PUBLIC_URL=https://example.invalid",
      );
    const configPath = path.join(cwd, "candidate.env");
    await writeFile(configPath, candidate);
    await chmod(configPath, 0o600);
    const result = run(["doctor", "--config", configPath]);
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("MODEL_PRICE_EXAMPLE_UNREVIEWED");
    expect(result.stdout).toContain("PUBLIC_URL_NOT_MATCHING_LOOPBACK_PORT");
    expect(result.stdout).toContain("AUTHORIZE_PROVIDER_CALLS");
    expect(result.stdout).not.toContain("sk-test-12345");
    expect(result.stdout).not.toContain("https://example.invalid");
  });

  it("accepts valid loopback configuration while still reporting launch gates", async () => {
    const cwd = await tempDirectory();
    const candidate = (await readFile(templatePath, "utf8"))
      .replace(
        /^LANTERN_MIGRATOR_DB_PASSWORD=.*$/m,
        `LANTERN_MIGRATOR_DB_PASSWORD=${"a".repeat(40)}`,
      )
      .replace(
        /^LANTERN_API_DB_PASSWORD=.*$/m,
        `LANTERN_API_DB_PASSWORD=${"b".repeat(40)}`,
      )
      .replace(
        /^LANTERN_WORKER_DB_PASSWORD=.*$/m,
        `LANTERN_WORKER_DB_PASSWORD=${"c".repeat(40)}`,
      )
      .replace(
        /^LANTERN_DASHBOARD_DB_PASSWORD=.*$/m,
        `LANTERN_DASHBOARD_DB_PASSWORD=${"d".repeat(40)}`,
      )
      .replace(
        /^PAYLOAD_DB_PASSWORD=.*$/m,
        `PAYLOAD_DB_PASSWORD=${"e".repeat(40)}`,
      )
      .replace(
        /^BETTER_AUTH_SECRET=.*$/m,
        `BETTER_AUTH_SECRET=${"f".repeat(40)}`,
      )
      .replace(/^PAYLOAD_SECRET=.*$/m, `PAYLOAD_SECRET=${"g".repeat(40)}`)
      .replace(
        /^LANTERN_CMS_COMMAND_SECRET=.*$/m,
        `LANTERN_CMS_COMMAND_SECRET=${"h".repeat(40)}`,
      )
      .replace(
        /^LANTERN_OPENSOUL_SIGNING_SECRET=.*$/m,
        `LANTERN_OPENSOUL_SIGNING_SECRET=${"i".repeat(40)}`,
      )
      .replace(
        /^LANTERN_PUBLIC_URL=.*$/m,
        "LANTERN_PUBLIC_URL=http://localhost:8080",
      )
      .replace(
        /^PAYLOAD_SERVER_URL=.*$/m,
        "PAYLOAD_SERVER_URL=http://localhost:8080",
      )
      .replace(/^OPENAI_API_KEY=.*$/m, "OPENAI_API_KEY=sk-test-12345")
      .replace(
        /^LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS=.*$/m,
        "LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS=1200000",
      )
      .replace(
        /^LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS=.*$/m,
        "LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS=2400000",
      )
      .replace(
        /^LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS=.*$/m,
        "LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS=3600000",
      )
      .replace(
        /^LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS=.*$/m,
        "LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS=4800000",
      );
    const configPath = path.join(cwd, "candidate.env");
    await writeFile(configPath, candidate);
    await chmod(configPath, 0o600);
    const result = run(["doctor", "--config", configPath]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: "configuration_ready",
      scope: "configuration_only",
      blockers: [],
    });
    expect(result.stdout).toContain("VERIFY_PROVIDER_HEALTH");
  });

  it("fails closed on unknown commands and unsafe env-file permissions", async () => {
    const cwd = await tempDirectory();
    const unknown = run(["activate"], { cwd });
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("CLI_USAGE");

    const envFile = path.join(cwd, "wide.env");
    await writeFile(envFile, await readFile(templatePath, "utf8"));
    await chmod(envFile, 0o644);
    const doctor = run(["doctor", "--config", envFile], { cwd });
    expect(doctor.status).toBe(2);
    expect(doctor.stdout).toContain("ENV_PERMISSIONS_UNSAFE");
  });
});
