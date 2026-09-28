#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cms_root="$repository_root/apps/cms"
payload_bin="$cms_root/node_modules/.bin/payload"

if [ ! -x "$payload_bin" ]; then
  echo "payload.migration_failed reason=payload_cli_missing" >&2
  exit 1
fi

if [ -n "${PAYLOAD_DATABASE_URL:-}" ] && [ -n "${PAYLOAD_DATABASE_URL_FILE:-}" ]; then
  echo "payload.migration_refused reason=ambiguous_database_url" >&2
  exit 1
fi

if [ -n "${PAYLOAD_DATABASE_URL_FILE:-}" ]; then
  PAYLOAD_DATABASE_URL=$(
    PAYLOAD_DATABASE_URL_FILE="$PAYLOAD_DATABASE_URL_FILE" \
      node --input-type=module <<'EOF'
import { readFileSync, statSync } from "node:fs";

const path = process.env.PAYLOAD_DATABASE_URL_FILE;
let stats;
try {
  stats = statSync(path);
} catch {
  process.stderr.write(
    "payload.migration_refused reason=database_url_file_unreadable\n",
  );
  process.exit(1);
}
if (!stats.isFile() || (stats.mode & 0o077) !== 0) {
  process.stderr.write(
    "payload.migration_refused reason=database_url_file_insecure\n",
  );
  process.exit(1);
}
if (stats.size > 65536) {
  process.stderr.write(
    "payload.migration_refused reason=database_url_file_unreadable\n",
  );
  process.exit(1);
}
const value = readFileSync(path, "utf8").trim();
if (value.length === 0 || value.includes("\0")) {
  process.stderr.write(
    "payload.migration_refused reason=database_url_missing\n",
  );
  process.exit(1);
}
process.stdout.write(value);
EOF
  )
  export PAYLOAD_DATABASE_URL
  unset PAYLOAD_DATABASE_URL_FILE
fi

if [ -z "${PAYLOAD_DATABASE_URL:-}" ]; then
  echo "payload.migration_refused reason=database_url_missing" >&2
  exit 1
fi

export PAYLOAD_DB_PUSH=false

lock_dir=$(mktemp -d)
lock_fifo="$lock_dir/ready"
mkfifo "$lock_fifo"
lock_pid=
release_payload_lock() {
  if [ -n "${lock_pid:-}" ]; then
    kill "$lock_pid" 2>/dev/null || true
    wait "$lock_pid" 2>/dev/null || true
    lock_pid=
  fi
  rm -rf "$lock_dir"
}
trap release_payload_lock EXIT
trap 'exit 1' INT TERM

CMS_ROOT="$cms_root" node --input-type=module <<'EOF' >"$lock_fifo" &
import { createRequire } from "node:module";
import { join } from "node:path";

const cmsRoot = process.env.CMS_ROOT;
let client;
let locked = false;
const release = async () => {
  try {
    if (client && locked) {
      locked = false;
      await client.query(
        "SELECT pg_advisory_unlock(hashtextextended('lantern:payload-migrations', 0))",
      );
    }
  } finally {
    await client?.end().catch(() => {});
  }
};
try {
  const require = createRequire(join(cmsRoot, "package.json"));
  const { Client } = createRequire(require.resolve("@payloadcms/db-postgres"))(
    "pg",
  );
  client = new Client({
    connectionString: process.env.PAYLOAD_DATABASE_URL,
    connectionTimeoutMillis: 10_000,
  });
  await client.connect();
  await client.query("SET lock_timeout = '30s'");
  await client.query(
    "SELECT pg_advisory_lock(hashtextextended('lantern:payload-migrations', 0))",
  );
  locked = true;
  process.stdout.write("payload.migration_lock status=acquired\n");
  await new Promise((resolve) => {
    process.once("SIGTERM", resolve);
    process.once("SIGINT", resolve);
  });
  await release();
} catch (error) {
  const code =
    error && typeof error === "object" && "code" in error ? error.code : "";
  const reason =
    code === "55P03"
      ? "lock_timeout"
      : code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND"
        ? "payload_cli_missing"
        : "database_unreachable";
  process.stderr.write(`payload.migration_failed reason=${reason}\n`);
  await client?.end().catch(() => {});
  process.exitCode = 1;
}
EOF
lock_pid=$!
lock_status=$(head -n 1 "$lock_fifo" || true)
if [ "$lock_status" != "payload.migration_lock status=acquired" ]; then
  exit 1
fi

cd "$cms_root"
"$payload_bin" migrate
"$payload_bin" migrate:status

CMS_ROOT="$cms_root" node --input-type=module <<'EOF'
import { createRequire } from "node:module";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const cmsRoot = process.env.CMS_ROOT;
let client;
let exitCode = 0;
try {
  const names = readdirSync(join(cmsRoot, "src/migrations"))
    .filter(
      (file) =>
        /^\d{8}_\d{6}_.+\.(ts|js)$/.test(file) && !file.endsWith(".d.ts"),
    )
    .map((file) => file.replace(/\.(ts|js)$/, ""))
    .sort();
  if (names.length === 0) {
    process.stderr.write(
      "payload.migration_failed reason=migrations_unreadable\n",
    );
    exitCode = 1;
  } else {
    const require = createRequire(join(cmsRoot, "package.json"));
    const { Client } = createRequire(
      require.resolve("@payloadcms/db-postgres"),
    )("pg");
    client = new Client({
      connectionString: process.env.PAYLOAD_DATABASE_URL,
      connectionTimeoutMillis: 10_000,
    });
    await client.connect();
    const applied = await client.query(
      "SELECT name FROM payload_migrations",
    );
    const appliedNames = new Set(
      applied.rows.map((row) => (typeof row.name === "string" ? row.name : "")),
    );
    const pending = names.filter((name) => !appliedNames.has(name));
    for (const name of names) {
      const ran = appliedNames.has(name) ? "yes" : "no";
      process.stdout.write(
        `payload.migration_status name=${name} ran=${ran}\n`,
      );
    }
    if (pending.length > 0) {
      process.stderr.write(
        `payload.migration_failed reason=pending count=${pending.length}\n`,
      );
      exitCode = 1;
    } else {
      process.stdout.write("payload.migration_complete pending=0\n");
    }
  }
} catch (error) {
  const code =
    error && typeof error === "object" && "code" in error ? error.code : "";
  const reason =
    code === "ENOENT" || code === "EACCES"
      ? "migrations_unreadable"
      : code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND"
        ? "payload_cli_missing"
        : "database_unreachable";
  process.stderr.write(`payload.migration_failed reason=${reason}\n`);
  exitCode = 1;
} finally {
  await client?.end().catch(() => {});
}
if (exitCode !== 0) process.exitCode = exitCode;
EOF
