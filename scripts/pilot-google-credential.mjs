#!/usr/bin/env node
import { readFile, lstat, open, rename, unlink } from "node:fs/promises";
import { resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { parseEnv } from "node:util";

/** Copies an explicitly selected local credential into an ignored pilot environment, never stdout. */
export async function importPilotGoogleCredential({
  sourceEnv,
  sourceRef,
  envFile,
  targetRef,
  apply = false,
}) {
  if (
    !/^[A-Z][A-Z0-9_]+_FILE$/.test(sourceRef) ||
    !/^LANTERN_(?:GA4|GOOGLE_PLAY|GOOGLE_PLAY_EXPORT)_SERVICE_ACCOUNT_JSON$/.test(
      targetRef,
    )
  )
    throw new Error("INVALID_CREDENTIAL_REFERENCE");
  const target = resolve(envFile);
  if (!basename(target).startsWith(".env."))
    throw new Error("PRIVATE_ENV_FILE_REQUIRED");
  const stat = await lstat(target);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
    throw new Error("PRIVATE_ENV_PERMISSIONS_REQUIRED");
  const source = parseEnv(await readFile(sourceEnv, "utf8"));
  if (!source[sourceRef]) throw new Error("SOURCE_REFERENCE_MISSING");
  const credential = JSON.parse(await readFile(source[sourceRef], "utf8"));
  if (
    credential.type !== "service_account" ||
    typeof credential.client_email !== "string" ||
    !credential.client_email.endsWith(".iam.gserviceaccount.com") ||
    typeof credential.private_key !== "string" ||
    !credential.private_key.includes("-----BEGIN PRIVATE KEY-----")
  )
    throw new Error("INVALID_SERVICE_ACCOUNT");
  const encoded = JSON.stringify(credential);
  if (encoded.length > 30_000 || /['$\r\n]/.test(encoded))
    throw new Error("UNSAFE_ENV_ENCODING");
  const before = await readFile(target, "utf8");
  const existing = parseEnv(before)[targetRef];
  if (existing) {
    if (existing !== encoded) throw new Error("CREDENTIAL_ALREADY_CONFIGURED");
    return { status: "already_configured", targetRef };
  }
  if (!apply) return { status: "ready_to_import", targetRef };
  const entry = `${targetRef}='${encoded}'`;
  const pattern = new RegExp(`^${targetRef}=.*$`, "m");
  const after = pattern.test(before)
    ? before.replace(pattern, () => entry)
    : `${before.trimEnd()}\n${entry}\n`;
  if (parseEnv(after)[targetRef] !== encoded)
    throw new Error("ENV_ROUNDTRIP_FAILED");
  const temporary = `${target}.tmp-${randomUUID()}`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(after);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    // Refuse to overwrite another operator's concurrent setup change.
    if ((await readFile(target, "utf8")) !== before)
      throw new Error("ENV_CHANGED_DURING_IMPORT");
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary);
    throw error;
  }
  return { status: "imported", targetRef };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const args = process.argv.slice(2);
    const options = { apply: args.includes("--apply") };
    const names = {
      "--source-env": "sourceEnv",
      "--source-ref": "sourceRef",
      "--env-file": "envFile",
      "--target-ref": "targetRef",
    };
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--apply") continue;
      const key = names[args[i]];
      if (!key || !args[i + 1]) throw new Error("INVALID_ARGUMENTS");
      options[key] = args[++i];
    }
    if (
      !options.sourceEnv ||
      !options.sourceRef ||
      !options.envFile ||
      !options.targetRef
    )
      throw new Error("INVALID_ARGUMENTS");
    process.stdout.write(
      `${JSON.stringify(await importPilotGoogleCredential(options))}\n`,
    );
  } catch {
    process.stderr.write(
      "Credential import refused; check references, file permissions and existing configuration. No secret values were printed.\n",
    );
    process.exitCode = 1;
  }
}
