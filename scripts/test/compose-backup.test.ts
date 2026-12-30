import { afterEach, describe, expect, it } from "vitest";
import {
  chmod,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const roots: string[] = [];
async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "compose-backup-test-"));
  roots.push(dir);
  const bin = path.join(dir, "bin");
  await mkdir(bin);
  const log = path.join(dir, "calls.log");
  const keygenLog = path.join(dir, "keygen-paths.log");
  const started = path.join(dir, "started-projects");
  const put = async (name: string, body: string) => {
    const file = path.join(bin, name);
    await writeFile(file, `#!/bin/sh\n${body}\n`);
    await chmod(file, 0o755);
  };
  await put(
    "docker",
    `printf '%s\\n' "$*" >> '${log}'
if [ "$1" = compose ] && [ "$2" = version ]; then exit 0; fi
if [ "$1" = compose ]; then
  project=''; prior=''; for arg in "$@"; do [ "$prior" = -p ] && project=$arg; prior=$arg; done
  case " $* " in
    *' up -d '*lantern-db*) printf '%s\\n' "$project" >> '${started}' ;;
    *' exec '*pg_restore*) case "$project" in lantern-restore-test-*) grep -qx "$project" '${started}' || exit 8;; esac; exit 0 ;;
    *' exec '*pg_dump*) [ "\${FAIL_DUMP:-}" = yes ] && exit 9; printf 'fake-pg-dump' ;;
    *' exec '*psql*) case "$project" in lantern-restore-test-*) grep -qx "$project" '${started}' || exit 8;; esac; case "$*" in *lantern-db*applications*) printf '3\\n';; *payload-db*users*) printf '2\\n';; esac ;;
  esac
fi
if [ "$1" = ps ] && [ "\${FAIL_OWNERSHIP:-}" = yes ] && [ -s '${started}' ]; then exit 7; fi
if [ "$1" = ps ] || [ "$1" = volume ]; then exit 0; fi
exit 0`,
  );
  await put("stat", "exit 99");
  await put(
    "age-keygen",
    `if [ "$1" = -o ]; then [ -e "$2" ] && exit 1; printf 'AGE-SECRET-KEY-TEST\\n' > "$2"; exit 0; fi
if [ "$#" = 0 ]; then for candidate in "$(dirname -- "$LANTERN_COMPOSE_BACKUP_IDENTITY_FILE")"/.identity.*; do [ -e "$candidate" ] && printf '%s\\n' "$candidate" >> "$FAKE_KEYGEN_LOG"; done; printf 'AGE-SECRET-KEY-TEST\\n'; printf '# public key: age1testrecipient\\n' >&2; exit 0; fi
if [ "$1" = -y ]; then printf 'age1testrecipient\\n'; exit 0; fi`,
  );
  await put(
    "age",
    `while [ "$#" -gt 0 ]; do case "$1" in -o) out=$2; shift 2;; -d) decrypt=yes; shift;; -i|-r) shift 2;; *) input=$1; shift;; esac; done
if [ "\${WRONG_KEY:-}" = yes ] && [ "$decrypt" = yes ]; then exit 7; fi
cp "$input" "$out"`,
  );
  return {
    dir,
    bin,
    log,
    keygenLog,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      LANTERN_COMPOSE_PROJECT: "pilot-special",
      LANTERN_COMPOSE_ENV_FILE: path.join(dir, "compose.env"),
      LANTERN_COMPOSE_BACKUP_DIR: path.join(dir, "private"),
      LANTERN_COMPOSE_BACKUP_IDENTITY_FILE: path.join(
        dir,
        "secrets",
        "age-identity.txt",
      ),
      FAKE_KEYGEN_LOG: keygenLog,
    } satisfies NodeJS.ProcessEnv,
  };
}
const script = path.resolve(import.meta.dirname, "../compose-backup.sh");
function run(f: Awaited<ReturnType<typeof fixture>>, ...args: string[]) {
  return spawnSync(script, args, { cwd: f.dir, env: f.env, encoding: "utf8" });
}
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});

describe("compose-backup CLI", () => {
  it("dumps both private Compose databases with scoped roles and publishes an encrypted archive", async () => {
    const f = await fixture();
    await writeFile(
      path.join(f.dir, "compose.env"),
      "LANTERN_MIGRATOR_DB_PASSWORD=x\n",
    );
    const result = run(f, "backup");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Backup succeeded:");
    const calls = await readFile(f.log, "utf8");
    expect(calls).toContain(
      "-p pilot-special --env-file " + path.join(f.dir, "compose.env"),
    );
    expect(calls).toContain(
      "exec -T lantern-db pg_dump --format=custom --no-owner --no-acl -U lantern_migrator -d lantern",
    );
    expect(calls).toContain(
      "exec -T payload-db pg_dump --format=custom --no-owner --no-acl -U lantern_payload -d lantern_payload",
    );
    expect(calls).not.toMatch(/-p\s+.*--publish|ports:/);
    expect(await readdir(path.join(f.dir, "private"))).not.toContain(
      "age-identity.txt",
    );
    expect(
      await readFile(f.env.LANTERN_COMPOSE_BACKUP_IDENTITY_FILE, "utf8"),
    ).toContain("AGE-SECRET-KEY-TEST");
    expect(
      (await stat(f.env.LANTERN_COMPOSE_BACKUP_IDENTITY_FILE)).mode & 0o777,
    ).toBe(0o600);
    expect(
      (await stat(path.dirname(f.env.LANTERN_COMPOSE_BACKUP_IDENTITY_FILE)))
        .mode & 0o777,
    ).toBe(0o700);
    const temporaryIdentityPath = (await readFile(f.keygenLog, "utf8")).trim();
    expect(path.dirname(temporaryIdentityPath)).toBe(
      path.dirname(f.env.LANTERN_COMPOSE_BACKUP_IDENTITY_FILE),
    );
    expect(temporaryIdentityPath).not.toContain(
      f.env.LANTERN_COMPOSE_BACKUP_DIR,
    );
    const archivePath = result.stdout
      .split("Backup succeeded: ")[1]!
      .split(" (")[0]!;
    const archiveMembers = execFileSync("tar", ["-tf", archivePath], {
      encoding: "utf8",
    });
    expect(archiveMembers).not.toContain("identity");
  }, 20_000);

  it("does not publish a partial archive when either database dump fails", async () => {
    const f = await fixture();
    await writeFile(path.join(f.dir, "compose.env"), "x");
    Object.assign(f.env, { FAIL_DUMP: "yes" });
    const result = run(f, "backup");
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Backup succeeded:");
    const { readdir } = await import("node:fs/promises");
    expect(
      (await readdir(path.join(f.dir, "private"))).filter((n) =>
        n.endsWith(".tar.age"),
      ),
    ).toEqual([]);
  });

  it("refuses to replace an existing backup identity with unsafe permissions", async () => {
    const f = await fixture();
    await writeFile(path.join(f.dir, "compose.env"), "x");
    const identity = f.env.LANTERN_COMPOSE_BACKUP_IDENTITY_FILE;
    await mkdir(path.dirname(identity), { recursive: true, mode: 0o700 });
    await writeFile(identity, "keep");
    await chmod(identity, 0o644);
    const result = run(f, "backup");
    expect(result.status).not.toBe(0);
    expect(await readFile(identity, "utf8")).toBe("keep");
  });

  it("refuses to place the identity inside the archive directory", async () => {
    const f = await fixture();
    await writeFile(path.join(f.dir, "compose.env"), "x");
    f.env.LANTERN_COMPOSE_BACKUP_IDENTITY_FILE = path.join(
      f.env.LANTERN_COMPOSE_BACKUP_DIR,
      "age-identity.txt",
    );
    const result = run(f, "backup");
    expect(result.status).not.toBe(0);
    await expect(
      readdir(f.env.LANTERN_COMPOSE_BACKUP_DIR),
    ).resolves.not.toContain("age-identity.txt");
  });

  it("refuses a symlink identity parent without writing through it", async () => {
    const f = await fixture();
    await writeFile(path.join(f.dir, "compose.env"), "x");
    const outside = path.join(f.dir, "outside-secrets");
    await mkdir(outside, { mode: 0o700 });
    await symlink(
      outside,
      path.dirname(f.env.LANTERN_COMPOSE_BACKUP_IDENTITY_FILE),
    );
    const result = run(f, "backup");
    expect(result.status).not.toBe(0);
    await expect(readdir(outside)).resolves.toEqual([]);
  });

  it("refuses an identity symlink and removes staging after decryption fails", async () => {
    const f = await fixture();
    await writeFile(path.join(f.dir, "compose.env"), "x");
    await mkdir(path.dirname(f.env.LANTERN_COMPOSE_BACKUP_IDENTITY_FILE), {
      recursive: true,
      mode: 0o700,
    });
    const externalKey = path.join(f.dir, "external-key");
    await writeFile(externalKey, "AGE-SECRET-KEY-TEST\n");
    await symlink(externalKey, f.env.LANTERN_COMPOSE_BACKUP_IDENTITY_FILE);
    const archive = path.join(f.dir, "broken.tar.age");
    await writeFile(archive, "not-a-real-archive");
    const before = await readdir(tmpdir());
    const result = run(f, "rehearse", archive);
    expect(result.status).not.toBe(0);
    expect(await readFile(externalKey, "utf8")).toBe("AGE-SECRET-KEY-TEST\n");
    const after = await readdir(tmpdir());
    expect(
      after
        .filter((name) => name.startsWith("lantern-compose-rehearse."))
        .sort(),
    ).toEqual(
      before
        .filter((name) => name.startsWith("lantern-compose-rehearse."))
        .sort(),
    );
    expect(await readFile(f.log, "utf8")).not.toContain(" -p ");
  });

  it("removes its plaintext staging directory when the identity cannot decrypt", async () => {
    const f = await fixture();
    await writeFile(path.join(f.dir, "compose.env"), "x");
    const identity = f.env.LANTERN_COMPOSE_BACKUP_IDENTITY_FILE;
    await mkdir(path.dirname(identity), { recursive: true, mode: 0o700 });
    await writeFile(identity, "AGE-SECRET-KEY-TEST\n");
    await chmod(identity, 0o600);
    const archive = path.join(f.dir, "input.tar.age");
    await writeFile(archive, "ciphertext");
    Object.assign(f.env, { WRONG_KEY: "yes" });
    const before = await readdir(tmpdir());
    const result = run(f, "rehearse", archive);
    expect(result.status).not.toBe(0);
    const after = await readdir(tmpdir());
    expect(
      after
        .filter((name) => name.startsWith("lantern-compose-rehearse."))
        .sort(),
    ).toEqual(
      before
        .filter((name) => name.startsWith("lantern-compose-rehearse."))
        .sort(),
    );
  });

  it("rehearses against a fresh random project and only tears down that project", async () => {
    const f = await fixture();
    await mkdir(f.env.LANTERN_COMPOSE_BACKUP_DIR, {
      recursive: true,
      mode: 0o700,
    });
    const identity = f.env.LANTERN_COMPOSE_BACKUP_IDENTITY_FILE;
    await mkdir(path.dirname(identity), { recursive: true, mode: 0o700 });
    await writeFile(identity, "AGE-SECRET-KEY-TEST\n");
    await chmod(identity, 0o600);
    await writeFile(path.join(f.dir, "compose.env"), "x");
    const source = path.join(f.dir, "backup.tar");
    const scratch = path.join(f.dir, "archive");
    await mkdir(scratch);
    await writeFile(
      path.join(scratch, "manifest.json"),
      JSON.stringify({
        formatVersion: 1,
        createdAt: "2026-01-01T00:00:00Z",
        sourceProject: "pilot-special",
        counts: { applications: 3, payloadUsers: 2 },
        databases: {
          "lantern-db": { file: "lantern-db.dump", sha256: "" },
          "payload-db": { file: "payload-db.dump", sha256: "" },
        },
      }),
    );
    await writeFile(path.join(scratch, "lantern-db.dump"), "fake-pg-dump");
    await writeFile(path.join(scratch, "payload-db.dump"), "fake-pg-dump");
    const crypto = await import("node:crypto");
    const manifest = JSON.parse(
      await readFile(path.join(scratch, "manifest.json"), "utf8"),
    );
    for (const name of ["lantern-db", "payload-db"])
      manifest.databases[name].sha256 = crypto
        .createHash("sha256")
        .update("fake-pg-dump")
        .digest("hex");
    await writeFile(
      path.join(scratch, "manifest.json"),
      JSON.stringify(manifest),
    );
    execFileSync("tar", [
      "-C",
      scratch,
      "-cf",
      source,
      "manifest.json",
      "lantern-db.dump",
      "payload-db.dump",
    ]);
    const encrypted = path.join(f.dir, "backup.tar.age");
    await writeFile(encrypted, await readFile(source));
    const result = run(f, "rehearse", encrypted);
    expect(result.status).toBe(0);
    const calls = await readFile(f.log, "utf8");
    expect(calls).toMatch(
      /-p lantern-restore-test-[a-f0-9]+ .* up -d --wait --wait-timeout 180 lantern-db payload-db/,
    );
    expect(calls).toMatch(
      /-p lantern-restore-test-[a-f0-9]+ .* down --volumes --remove-orphans/,
    );
    expect(calls).not.toMatch(/-p pilot-special .* down/);
    expect(calls).toContain(
      "pg_restore --exit-on-error --no-owner --no-acl -U lantern_migrator -d lantern",
    );

    await writeFile(path.join(scratch, "lantern-db.dump"), "tampered dump");
    const tamperedTar = path.join(f.dir, "tampered.tar");
    execFileSync("tar", [
      "-C",
      scratch,
      "-cf",
      tamperedTar,
      "manifest.json",
      "lantern-db.dump",
      "payload-db.dump",
    ]);
    await writeFile(encrypted, await readFile(tamperedTar));
    const beforeTampered = await readFile(f.log, "utf8");
    expect(run(f, "rehearse", encrypted).status).not.toBe(0);
    expect(
      (await readFile(f.log, "utf8")).slice(beforeTampered.length),
    ).not.toContain(" up -d ");

    await writeFile(path.join(scratch, "lantern-db.dump"), "fake-pg-dump");
    await rm(path.join(scratch, "lantern-db.dump"));
    await symlink("payload-db.dump", path.join(scratch, "lantern-db.dump"));
    const unsafeTar = path.join(f.dir, "unsafe.tar");
    execFileSync("tar", [
      "-C",
      scratch,
      "-cf",
      unsafeTar,
      "manifest.json",
      "lantern-db.dump",
      "payload-db.dump",
    ]);
    await writeFile(encrypted, await readFile(unsafeTar));
    expect(run(f, "rehearse", encrypted).status).not.toBe(0);

    await writeFile(encrypted, await readFile(source));
    await writeFile(path.join(f.dir, "started-projects"), "");
    Object.assign(f.env, { FAIL_OWNERSHIP: "yes" });
    const beforeOwnership = await readFile(f.log, "utf8");
    expect(run(f, "rehearse", encrypted).status).not.toBe(0);
    const ownershipCalls = (await readFile(f.log, "utf8")).slice(
      beforeOwnership.length,
    );
    expect(ownershipCalls).toContain(" up -d ");
    expect(ownershipCalls).not.toContain(" down --volumes ");
  }, 20_000);
});
