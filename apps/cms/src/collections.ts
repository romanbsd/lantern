import type { CollectionAfterChangeHook, CollectionConfig } from "payload";
import type { LearnPage } from "./payload-types";

export function createPayloadCollections(
  mediaStaticDir: string,
  staffSessionTtlSeconds = 7 * 24 * 60 * 60,
): CollectionConfig[] {
  if (
    !Number.isSafeInteger(staffSessionTtlSeconds) ||
    staffSessionTtlSeconds < 60 * 60 ||
    staffSessionTtlSeconds > 30 * 24 * 60 * 60
  ) {
    throw new Error(
      "LANTERN_STAFF_SESSION_TTL_SECONDS must be an integer between 3600 and 2592000",
    );
  }
  const users: CollectionConfig = {
    slug: "users",
    auth: {
      useAPIKey: true,
      useSessions: true,
      tokenExpiration: staffSessionTtlSeconds,
    },
    admin: { useAsTitle: "email" },
    access: {
      create: ({ req }) => Boolean(req.user),
      read: ({ req }) => Boolean(req.user),
      update: ({ req }) => Boolean(req.user),
      delete: ({ req }) => Boolean(req.user),
    },
    fields: [],
  };

  const media: CollectionConfig = {
    slug: "media",
    admin: {
      useAsTitle: "filename",
      defaultColumns: ["filename", "applicationId", "altText", "updatedAt"],
    },
    upload: {
      staticDir: mediaStaticDir,
      mimeTypes: ["image/*"],
    },
    access: {
      create: ({ req }) => Boolean(req.user),
      read: ({ req }) => Boolean(req.user),
      update: ({ req }) => Boolean(req.user),
      delete: () => false,
    },
    fields: [
      { name: "applicationId", type: "text", required: true, index: true },
      {
        name: "lanternMediaKey",
        type: "text",
        required: true,
        unique: true,
        index: true,
      },
      { name: "altText", type: "text", required: true, maxLength: 500 },
      { name: "contentSha256", type: "text", required: true, index: true },
    ],
  };

  const learnPages: CollectionConfig = {
    slug: "learn-pages",
    admin: {
      useAsTitle: "title",
      defaultColumns: [
        "title",
        "applicationSlug",
        "locale",
        "_status",
        "updatedAt",
      ],
    },
    versions: { drafts: true, maxPerDoc: 50 },
    access: {
      create: ({ req }) => Boolean(req.user),
      update: ({ req }) => Boolean(req.user),
      delete: () => false,
      read: ({ req }) =>
        req.user
          ? true
          : {
              and: [
                { _status: { equals: "published" } },
                { archivedAt: { exists: false } },
              ],
            },
    },
    fields: [
      { name: "title", type: "text", required: true, maxLength: 500 },
      { name: "slug", type: "text", required: true, index: true },
      { name: "locale", type: "text", required: true, index: true },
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
      { name: "excerpt", type: "textarea", maxLength: 1_000 },
      { name: "content", type: "textarea", required: true, maxLength: 200_000 },
      {
        name: "seo",
        type: "group",
        fields: [
          { name: "title", type: "text", required: true, maxLength: 70 },
          {
            name: "description",
            type: "textarea",
            required: true,
            maxLength: 170,
          },
          {
            name: "canonicalPath",
            type: "text",
            required: true,
            maxLength: 500,
          },
          {
            name: "noIndex",
            type: "checkbox",
            required: true,
            defaultValue: false,
          },
        ],
      },
      {
        name: "media",
        type: "array",
        maxRows: 50,
        fields: [
          {
            name: "mediaId",
            type: "relationship",
            relationTo: "media",
            required: true,
          },
          { name: "altText", type: "text", required: true, maxLength: 500 },
          {
            name: "placement",
            type: "select",
            required: true,
            options: ["hero", "inline", "social"],
          },
        ],
      },
      {
        name: "sourceAssetId",
        type: "text",
        required: true,
        index: true,
      },
      {
        name: "sourceApplicationId",
        type: "text",
        required: true,
        index: true,
      },
      {
        name: "lanternDocumentKey",
        type: "text",
        required: true,
        unique: true,
        index: true,
      },
      {
        name: "lanternContentSha256",
        type: "text",
        required: true,
        index: true,
      },
      {
        name: "lanternLastActionKey",
        type: "text",
        required: true,
        index: true,
      },
      { name: "archivedAt", type: "date", index: true },
      { name: "archiveReason", type: "textarea", maxLength: 2_000 },
    ],
    hooks: {
      afterChange: [
        (({ doc, operation, req }) => {
          req.payload.logger.info(
            {
              eventType: "cms.learn_page.changed",
              operation,
              documentId: doc.id,
              applicationSlug: doc.applicationSlug,
              locale: doc.locale,
              status: doc._status,
              archived: Boolean(doc.archivedAt),
            },
            "Learn page changed",
          );
          return doc;
        }) satisfies CollectionAfterChangeHook<LearnPage>,
      ],
    },
  };

  return [users, media, learnPages];
}
