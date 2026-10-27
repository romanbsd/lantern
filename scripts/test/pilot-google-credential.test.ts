import { mkdtemp, writeFile, readFile, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { afterEach, expect, it } from "vitest";
import { importPilotGoogleCredential } from "../pilot-google-credential.mjs";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "lantern-credential-test-"));
  directories.push(directory);
  const key = join(directory, "fake-service-account.json"),
    envFile = join(directory, ".env.pilot"),
    sourceEnv = join(directory, ".env.source");
  const credential = {
    type: "service_account",
    client_email: "test@example.iam.gserviceaccount.com",
    private_key:
      "-----BEGIN PRIVATE KEY-----\nDISPOSABLE-TEST-ONLY\n-----END PRIVATE KEY-----\n",
  };
  await writeFile(key, JSON.stringify(credential), { mode: 0o600 });
  await writeFile(sourceEnv, `TEST_GOOGLE_KEY_FILE=${key}\n`, { mode: 0o600 });
  await writeFile(
    envFile,
    "EXISTING=keep\nLANTERN_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON=\n",
    { mode: 0o600 },
  );
  const options = {
    sourceEnv,
    sourceRef: "TEST_GOOGLE_KEY_FILE",
    envFile,
    targetRef: "LANTERN_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
  };
  return { key, credential, envFile, options };
}
it("previews without writing, imports privately, preserves other values and refuses replacement", async () => {
  const h = await fixture();
  const original = await readFile(h.envFile, "utf8");
  expect(await importPilotGoogleCredential(h.options)).toEqual({
    status: "ready_to_import",
    targetRef: h.options.targetRef,
  });
  expect(await readFile(h.envFile, "utf8")).toBe(original);
  const result = await importPilotGoogleCredential({
    ...h.options,
    apply: true,
  });
  expect(JSON.stringify(result)).not.toContain("DISPOSABLE-TEST-ONLY");
  const values = parseEnv(await readFile(h.envFile, "utf8"));
  expect(values.EXISTING).toBe("keep");
  expect(JSON.parse(values[h.options.targetRef]!)).toEqual(h.credential);
  expect(
    (await importPilotGoogleCredential({ ...h.options, apply: true })).status,
  ).toBe("already_configured");
  await writeFile(
    h.key,
    JSON.stringify({
      ...h.credential,
      client_email: "changed@example.iam.gserviceaccount.com",
    }),
  );
  await expect(
    importPilotGoogleCredential({ ...h.options, apply: true }),
  ).rejects.toThrow("ALREADY_CONFIGURED");
});
it("refuses unsafe permissions, references and interpolation without changing the destination", async () => {
  const h = await fixture(),
    original = await readFile(h.envFile, "utf8");
  await chmod(h.envFile, 0o644);
  await expect(
    importPilotGoogleCredential({ ...h.options, apply: true }),
  ).rejects.toThrow("PERMISSIONS");
  await chmod(h.envFile, 0o600);
  await expect(
    importPilotGoogleCredential({
      ...h.options,
      targetRef: "OPENAI_API_KEY",
      apply: true,
    }),
  ).rejects.toThrow("REFERENCE");
  await writeFile(
    h.key,
    JSON.stringify({ ...h.credential, project_id: "$SECRET" }),
  );
  await expect(
    importPilotGoogleCredential({ ...h.options, apply: true }),
  ).rejects.toThrow("ENCODING");
  expect(await readFile(h.envFile, "utf8")).toBe(original);
});
