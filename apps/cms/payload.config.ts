import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { postgresAdapter } from "@payloadcms/db-postgres";
import { buildConfig, type CollectionConfig } from "payload";

const filename = fileURLToPath(import.meta.url);
const directory = dirname(filename);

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
    defaultColumns: ["title", "projectSlug", "_status", "updatedAt"],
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
      name: "projectSlug",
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
    { name: "sourceProjectId", type: "text", required: true, index: true },
  ],
};

const databaseUrl = process.env.PAYLOAD_DATABASE_URL;
const secret = process.env.PAYLOAD_SECRET;
if (!databaseUrl) throw new Error("PAYLOAD_DATABASE_URL is required");
if (!secret || secret.length < 32)
  throw new Error("PAYLOAD_SECRET must contain at least 32 characters");

export default buildConfig({
  admin: {
    user: Users.slug,
    importMap: {
      baseDir: resolve(directory),
    },
  },
  collections: [Users, LearnPages],
  db: postgresAdapter({
    pool: { connectionString: databaseUrl },
    push: process.env.PAYLOAD_DB_PUSH === "true",
  }),
  secret,
  serverURL: process.env.PAYLOAD_SERVER_URL ?? "http://127.0.0.1:3211",
  typescript: {
    outputFile: resolve(directory, "src/payload-types.ts"),
  },
});
