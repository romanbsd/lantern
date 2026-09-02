import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { postgresAdapter } from "@payloadcms/db-postgres";
import { buildConfig, type CollectionConfig } from "payload";
import { createLogger, parseLogLevel } from "@lantern/observability";
import { createLanternCommandEndpoint } from "./src/lantern-command-endpoint";

const filename = fileURLToPath(import.meta.url);
const directory = dirname(filename);
const logger = createLogger({
  service: "lantern-cms",
  level: parseLogLevel(process.env.LANTERN_LOG_LEVEL),
});

const Users: CollectionConfig = {
  slug: "users",
  auth: {
    useAPIKey: true,
  },
  admin: {
    useAsTitle: "email",
  },
  access: {
    create: ({ req }) => Boolean(req.user),
    read: ({ req }) => Boolean(req.user),
    update: ({ req }) => Boolean(req.user),
    delete: ({ req }) => Boolean(req.user),
  },
  fields: [],
};

const LearnPages: CollectionConfig = {
  slug: "learn-pages",
  admin: {
    useAsTitle: "title",
    defaultColumns: ["title", "applicationSlug", "_status", "updatedAt"],
  },
  versions: {
    drafts: true,
  },
  access: {
    create: ({ req }) => Boolean(req.user),
    update: ({ req }) => Boolean(req.user),
    delete: () => false,
    read: ({ req }) => (req.user ? true : { _status: { equals: "published" } }),
  },
  fields: [
    { name: "title", type: "text", required: true },
    { name: "slug", type: "text", required: true, unique: true, index: true },
    {
      name: "applicationSlug",
      type: "text",
      required: true,
      index: true,
      admin: {
        description:
          "Lantern application slug. Applications are registered in the control plane.",
      },
    },
    { name: "content", type: "textarea", required: true },
    {
      name: "sourceAssetId",
      type: "text",
      required: true,
      unique: true,
      index: true,
    },
    { name: "sourceApplicationId", type: "text", required: true, index: true },
  ],
  hooks: {
    afterChange: [
      ({ doc, operation, req }) => {
        req.payload.logger.info(
          {
            eventType: "cms.learn_page.changed",
            operation,
            documentId: doc.id,
            applicationSlug: doc.applicationSlug,
            status: doc._status,
          },
          "Learn page changed",
        );
        return doc;
      },
    ],
  },
};

const databaseUrl = process.env.PAYLOAD_DATABASE_URL;
const secret = process.env.PAYLOAD_SECRET;
const commandSecret = process.env.LANTERN_CMS_COMMAND_SECRET;
const serverUrl = process.env.PAYLOAD_SERVER_URL ?? "http://127.0.0.1:3211";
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
    user: Users.slug,
    components: {
      views: {
        dashboard: {
          Component: "/src/components/LanternDashboard#LanternDashboard",
        },
      },
    },
    importMap: {
      baseDir: resolve(directory),
      importMapFile: resolve(directory, "src/app/(payload)/admin/importMap.ts"),
    },
  },
  collections: [Users, LearnPages],
  endpoints: [
    createLanternCommandEndpoint({
      lanternUrl: process.env.LANTERN_COMMAND_URL ?? "http://127.0.0.1:3210",
      secret: commandSecret,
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
