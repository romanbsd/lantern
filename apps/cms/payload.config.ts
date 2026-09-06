import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { postgresAdapter } from "@payloadcms/db-postgres";
import { buildConfig } from "payload";
import { createLogger, parseLogLevel } from "@lantern/observability";
import { createLanternCommandEndpoint } from "./src/lantern-command-endpoint";
import { createLanternAgentsEndpoints } from "./src/lantern-agents-endpoints";
import { materializeSecretEnvironment } from "@lantern/config";
import { createPayloadCollections } from "./src/collections";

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

export default buildConfig({
  logger,
  admin: {
    user: "users",
    components: {
      afterNavLinks: ["/src/components/AgentsNavLink#AgentsNavLink"],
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
  collections: createPayloadCollections(resolve(directory, "media")),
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
    push: process.env.PAYLOAD_DB_PUSH === "true",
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
