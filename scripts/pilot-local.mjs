#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { open, readFile, stat, unlink } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { parseEnv } from "node:util";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const templatePath = path.resolve(scriptDirectory, "../.env.compose.example");
const coreSecrets = [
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
const prices = [
  "LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS",
  "LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS",
  "LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS",
  "LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS",
];
const safeErrorCodes = new Set([
  "CLI_USAGE",
  "ENV_ALREADY_EXISTS",
  "ENV_CREATE_FAILED",
  "TEMPLATE_UNAVAILABLE",
  "SOURCE_ENV_UNREADABLE",
  "SOURCE_ENV_MALFORMED",
  "SOURCE_ENV_INVALID",
  "OPENAI_API_KEY_UNSAFE",
]);

function parseEnvironment(contents) {
  for (const line of contents.split(/\r?\n/)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    if (!/^\s*[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line))
      return { values: null, error: "ENV_MALFORMED" };
  }
  try {
    return { values: parseEnv(contents), error: null };
  } catch {
    return { values: null, error: "ENV_MALFORMED" };
  }
}

function renderEntry(contents, name, value) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const line = new RegExp(`^${escaped}=.*$`, "m");
  if (!line.test(contents)) return `${contents.trimEnd()}\n${name}=${value}\n`;
  return contents.replace(line, `${name}=${value}`);
}

function randomSecret() {
  return randomBytes(32).toString("base64url");
}

function safeApiKey(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 4096 &&
    /^[\x21-\x7e]+$/.test(value) &&
    !/[#$'"\\{}]/.test(value)
  );
}

async function readOptionalSourceKey(sourceEnvPath) {
  if (!sourceEnvPath) return undefined;
  let source;
  try {
    source = await readFile(sourceEnvPath, "utf8");
  } catch {
    throw new Error("SOURCE_ENV_UNREADABLE");
  }
  const parsed = parseEnvironment(source);
  if (parsed.error) throw new Error(parsed.error);
  return parsed.values.OPENAI_API_KEY;
}

export async function initEnvironment({
  envFile = ".env.compose",
  sourceEnv,
} = {}) {
  const targetPath = path.resolve(envFile);
  let handle;
  try {
    handle = await open(
      targetPath,
      fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
      0o600,
    );
  } catch (error) {
    if (error?.code === "EEXIST") throw new Error("ENV_ALREADY_EXISTS");
    throw new Error("ENV_CREATE_FAILED");
  }

  try {
    await handle.chmod(0o600);
    let contents;
    try {
      contents = await readFile(templatePath, "utf8");
    } catch {
      throw new Error("TEMPLATE_UNAVAILABLE");
    }

    let sourceKey;
    try {
      sourceKey =
        process.env.OPENAI_API_KEY || (await readOptionalSourceKey(sourceEnv));
    } catch (error) {
      throw new Error(
        error?.message === "ENV_MALFORMED"
          ? "SOURCE_ENV_MALFORMED"
          : (error?.message ?? "SOURCE_ENV_INVALID"),
      );
    }
    if (sourceKey !== undefined && !safeApiKey(sourceKey))
      throw new Error("OPENAI_API_KEY_UNSAFE");

    for (const name of coreSecrets)
      contents = renderEntry(contents, name, randomSecret());
    contents = renderEntry(contents, "OPENAI_API_KEY", sourceKey ?? "");
    contents = renderEntry(contents, "LANTERN_HTTP_PORT", "8080");
    contents = renderEntry(
      contents,
      "LANTERN_PUBLIC_URL",
      "http://localhost:8080",
    );
    contents = renderEntry(
      contents,
      "PAYLOAD_SERVER_URL",
      "http://localhost:8080",
    );
    contents = renderEntry(contents, "LANTERN_SIGNUP_ENABLED", "false");
    await handle.writeFile(contents, { encoding: "utf8" });
    await handle.sync();
    return { path: targetPath, openAiKeyPresent: Boolean(sourceKey) };
  } catch (error) {
    await handle.close().catch(() => {});
    await unlink(targetPath).catch(() => {});
    throw error;
  } finally {
    await handle.close().catch(() => {});
  }
}

function isLoopbackUrl(value, expectedPort) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      url.port === String(expectedPort) &&
      !url.username &&
      !url.password &&
      (url.pathname === "/" || url.pathname === "") &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function inspectEnvironment(values) {
  const blockers = [];
  const add = (name, reason) => blockers.push({ name, reason });

  for (const name of coreSecrets) {
    const value = values[name];
    if (
      !value ||
      /^replace-with-/i.test(value) ||
      !/^[A-Za-z0-9_-]{32,}$/.test(value)
    )
      add(name, "CORE_SECRET_MISSING_OR_PLACEHOLDER");
  }
  if (!values.OPENAI_API_KEY || /^replace-with-/i.test(values.OPENAI_API_KEY)) {
    add("OPENAI_API_KEY", "PROVIDER_KEY_MISSING");
  } else if (!safeApiKey(values.OPENAI_API_KEY)) {
    add("OPENAI_API_KEY", "PROVIDER_KEY_UNSAFE");
  }

  const port = values.LANTERN_HTTP_PORT;
  if (
    !/^[0-9]+$/.test(port ?? "") ||
    Number(port) < 1 ||
    Number(port) > 65535
  ) {
    add("LANTERN_HTTP_PORT", "HTTP_PORT_INVALID");
  } else {
    for (const name of ["LANTERN_PUBLIC_URL", "PAYLOAD_SERVER_URL"]) {
      if (!isLoopbackUrl(values[name], Number(port)))
        add(name, "PUBLIC_URL_NOT_MATCHING_LOOPBACK_PORT");
    }
    try {
      if (
        new URL(values.LANTERN_PUBLIC_URL).origin !==
        new URL(values.PAYLOAD_SERVER_URL).origin
      ) {
        add("PAYLOAD_SERVER_URL", "PUBLIC_ORIGIN_CONFLICT");
      }
    } catch {
      // The URL-specific blockers above cover malformed values without exposing them.
    }
  }
  if (values.LANTERN_SIGNUP_ENABLED !== "false")
    add("LANTERN_SIGNUP_ENABLED", "PUBLIC_SIGNUP_MUST_BE_DISABLED");

  for (const name of prices) {
    const value = values[name];
    if (
      !/^[0-9]+$/.test(value ?? "") ||
      !Number.isSafeInteger(Number(value)) ||
      Number(value) <= 0
    ) {
      add(name, "MODEL_PRICE_INVALID");
    } else if (Number(value) === 1) {
      add(name, "MODEL_PRICE_EXAMPLE_UNREVIEWED");
    }
  }

  return {
    status: blockers.length ? "blocked" : "configuration_ready",
    scope: "configuration_only",
    blockers,
    launchPrerequisites: [
      "REVIEW_MODEL_PRICES",
      "AUTHORIZE_PROVIDER_CALLS",
      "AUTHORIZE_SPEND",
      "VERIFY_PROVIDER_HEALTH",
    ],
  };
}

export async function doctorEnvironment(envFile = ".env.compose") {
  let contents;
  let fileInfo;
  try {
    contents = await readFile(path.resolve(envFile), "utf8");
    fileInfo = await stat(path.resolve(envFile));
  } catch {
    return {
      status: "blocked",
      scope: "configuration_only",
      blockers: [{ name: "ENV_FILE", reason: "ENV_UNREADABLE" }],
      launchPrerequisites: [
        "REVIEW_MODEL_PRICES",
        "AUTHORIZE_PROVIDER_CALLS",
        "AUTHORIZE_SPEND",
        "VERIFY_PROVIDER_HEALTH",
      ],
    };
  }
  const parsed = parseEnvironment(contents);
  if (parsed.error) {
    return {
      status: "blocked",
      scope: "configuration_only",
      blockers: [{ name: "ENV_FILE", reason: parsed.error }],
      launchPrerequisites: [
        "REVIEW_MODEL_PRICES",
        "AUTHORIZE_PROVIDER_CALLS",
        "AUTHORIZE_SPEND",
        "VERIFY_PROVIDER_HEALTH",
      ],
    };
  }
  const result = inspectEnvironment(parsed.values);
  if ((fileInfo.mode & 0o077) !== 0) {
    result.blockers.push({
      name: "ENV_FILE",
      reason: "ENV_PERMISSIONS_UNSAFE",
    });
    result.status = "blocked";
  }
  return result;
}

function parseArgs(args) {
  args = args.filter((argument) => argument !== "--");
  if (args.length === 0 || !["init", "doctor"].includes(args[0]))
    throw new Error("CLI_USAGE");
  const options = { command: args[0], envFile: ".env.compose" };
  for (let index = 1; index < args.length; index += 1) {
    const option = args[index];
    if (option !== "--config" && option !== "--source-env")
      throw new Error("CLI_USAGE");
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error("CLI_USAGE");
    if (option === "--config") options.envFile = value;
    else if (options.command === "init") options.sourceEnv = value;
    else throw new Error("CLI_USAGE");
    index += 1;
  }
  return options;
}

async function main(args) {
  let options;
  try {
    options = parseArgs(args);
    if (options.command === "init") {
      const result = await initEnvironment(options);
      process.stdout.write(
        `${JSON.stringify({ status: "initialized", path: result.path, openAiKeyPresent: result.openAiKeyPresent })}\n`,
      );
      return 0;
    }
    const result = await doctorEnvironment(options.envFile);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === "blocked" ? 2 : 0;
  } catch (error) {
    const reason = safeErrorCodes.has(error?.message)
      ? error.message
      : "CLI_FAILED";
    process.stderr.write(`${JSON.stringify({ status: "error", reason })}\n`);
    return 2;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  process.exitCode = await main(process.argv.slice(2));
}
