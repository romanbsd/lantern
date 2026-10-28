import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { postgresAdapter } from "@payloadcms/db-postgres";
import { buildConfig } from "payload";
import { createLogger, parseLogLevel } from "@lantern/observability";
import { createLanternCommandEndpoint } from "./src/lantern-command-endpoint";
import { createLanternAgentsEndpoints } from "./src/lantern-agents-endpoints";
import { materializeSecretEnvironment } from "@lantern/config";
import { createPayloadCollections } from "./src/collections";
import { migrations } from "./src/migrations";

const environment = materializeSecretEnvironment(process.env, [
  { name: "PAYLOAD_DATABASE_URL" },
  { name: "LANTERN_DATABASE_URL" },
  { name: "PAYLOAD_SECRET", minLength: 32 },
  { name: "LANTERN_CMS_COMMAND_SECRET", minLength: 32 },
  { name: "PAYLOAD_API_KEY", required: false },
]);

const filename = fileURLToPath(import.meta.url);
const directory = dirname(filename);
const logger = createLogger({
  service: "lantern-cms",
  level: parseLogLevel(process.env.LANTERN_LOG_LEVEL),
});

const databaseUrl = environment.PAYLOAD_DATABASE_URL;
const secret = environment.PAYLOAD_SECRET;
const commandSecret = environment.LANTERN_CMS_COMMAND_SECRET;
const serverUrl = environment.PAYLOAD_SERVER_URL ?? "http://127.0.0.1:3211";
if (!databaseUrl) throw new Error("PAYLOAD_DATABASE_URL is required");
if (!secret || secret.length < 32)
  throw new Error("PAYLOAD_SECRET must contain at least 32 characters");
if (!commandSecret || commandSecret.length < 32)
  throw new Error(
    "LANTERN_CMS_COMMAND_SECRET must contain at least 32 characters",
  );
const migrationDir = resolve(directory, "src/migrations");
// The production Next server bundles this config and does not ship
// src/migrations next to the chunk. A missing directory there is expected.
// When the source tree is present, every registered migration must be on disk.
let migrationFiles: Set<string> | undefined;
try {
  migrationFiles = new Set(
    readdirSync(migrationDir)
      .filter(
        (file) =>
          /^\d{8}_\d{6}_.+\.(ts|js)$/.test(file) && !file.endsWith(".d.ts"),
      )
      .map((file) => file.replace(/\.(ts|js)$/, "")),
  );
} catch (error) {
  const code =
    error && typeof error === "object" && "code" in error ? error.code : "";
  if (code !== "ENOENT")
    throw new Error(
      `Payload schema migrations are unreadable (${String(code)})`,
      { cause: error },
    );
}
const registeredMigrations = new Set(
  migrations.map((migration) => migration.name),
);
if (
  migrations.length === 0 ||
  (migrationFiles !== undefined &&
    (migrations.some((migration) => !migrationFiles.has(migration.name)) ||
      [...migrationFiles].some((name) => !registeredMigrations.has(name))))
) {
  throw new Error("Payload schema migrations are missing");
}

export default buildConfig({
  logger,
  admin: {
    user: "users",
    components: {
      beforeLogin: ["/src/components/OperatorLoginNotice#OperatorLoginNotice"],
      views: {
        dashboard: {
          Component: "/src/components/LanternDashboard#LanternDashboard",
        },
        agentsFleet: {
          Component: "/src/components/AgentsFleetView#AgentsFleetView",
          path: "/agents",
          exact: true,
        },
        agentDetail: {
          Component: "/src/components/AgentDetailView#AgentDetailView",
          path: "/agents/:agentKey",
        },
      },
    },
    importMap: {
      baseDir: resolve(directory),
      importMapFile: resolve(directory, "src/app/(payload)/admin/importMap.ts"),
    },
  },
  collections: createPayloadCollections(
    resolve(directory, "media"),
    environment.LANTERN_STAFF_SESSION_TTL_SECONDS === undefined
      ? undefined
      : Number(environment.LANTERN_STAFF_SESSION_TTL_SECONDS),
  ),
  endpoints: [
    createLanternCommandEndpoint({
      lanternUrl: environment.LANTERN_COMMAND_URL ?? "http://127.0.0.1:3210",
      secret: commandSecret,
      serviceId: environment.LANTERN_CMS_SERVICE_ID ?? "payload-cms",
      payloadOrigin: new URL(serverUrl).origin,
    }),
    ...createLanternAgentsEndpoints({
      lanternUrl: environment.LANTERN_COMMAND_URL ?? "http://127.0.0.1:3210",
      secret: commandSecret,
      serviceId: environment.LANTERN_CMS_SERVICE_ID ?? "payload-cms",
      payloadOrigin: new URL(serverUrl).origin,
    }),
  ],
  db: postgresAdapter({
    pool: { connectionString: databaseUrl },
    // Development push is opt-in for a disposable database. Production and
    // scripts/migrate-payload.sh apply src/migrations instead. Do not set
    // prodMigrations: Payload 3.90 runs that list during production connect(),
    // which would hide a skipped migration job from the readiness check.
    push: process.env.PAYLOAD_DB_PUSH === "true",
    migrationDir,
  }),
  secret,
  routes: {
    api: "/payload-api",
    graphQL: "/payload-graphql",
    graphQLPlayground: "/payload-graphql-playground",
  },
  serverURL: serverUrl,
  typescript: {
    outputFile: resolve(directory, "src/payload-types.ts"),
  },
});
