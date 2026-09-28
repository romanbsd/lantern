import {
  sql,
  type MigrateDownArgs,
  type MigrateUpArgs,
} from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_learn_pages_media_placement" AS ENUM('hero', 'inline', 'social');
  CREATE TYPE "public"."enum_learn_pages_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__learn_pages_v_version_media_placement" AS ENUM('hero', 'inline', 'social');
  CREATE TYPE "public"."enum__learn_pages_v_version_status" AS ENUM('draft', 'published');
  CREATE TABLE "users_sessions" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"created_at" timestamp(3) with time zone,
  	"expires_at" timestamp(3) with time zone NOT NULL
  );
  
  CREATE TABLE "users" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"enable_a_p_i_key" boolean,
  	"api_key" varchar,
  	"api_key_index" varchar,
  	"email" varchar NOT NULL,
  	"reset_password_token" varchar,
  	"reset_password_expiration" timestamp(3) with time zone,
  	"salt" varchar,
  	"hash" varchar,
  	"reset_password_requested_at" timestamp(3) with time zone,
  	"login_attempts" numeric DEFAULT 0,
  	"lock_until" timestamp(3) with time zone
  );
  
  CREATE TABLE "media" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"application_id" varchar NOT NULL,
  	"lantern_media_key" varchar NOT NULL,
  	"alt_text" varchar NOT NULL,
  	"content_sha256" varchar NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"url" varchar,
  	"thumbnail_u_r_l" varchar,
  	"filename" varchar,
  	"mime_type" varchar,
  	"filesize" numeric,
  	"width" numeric,
  	"height" numeric,
  	"focal_x" numeric,
  	"focal_y" numeric
  );
  
  CREATE TABLE "learn_pages_media" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"media_id_id" integer,
  	"alt_text" varchar,
  	"placement" "enum_learn_pages_media_placement"
  );
  
  CREATE TABLE "learn_pages" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"title" varchar,
  	"slug" varchar,
  	"locale" varchar,
  	"application_slug" varchar,
  	"excerpt" varchar,
  	"content" varchar,
  	"seo_title" varchar,
  	"seo_description" varchar,
  	"seo_canonical_path" varchar,
  	"seo_no_index" boolean DEFAULT false,
  	"source_asset_id" varchar,
  	"source_application_id" varchar,
  	"lantern_document_key" varchar,
  	"lantern_content_sha256" varchar,
  	"lantern_last_action_key" varchar,
  	"archived_at" timestamp(3) with time zone,
  	"archive_reason" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_learn_pages_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "_learn_pages_v_version_media" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"media_id_id" integer,
  	"alt_text" varchar,
  	"placement" "enum__learn_pages_v_version_media_placement",
  	"_uuid" varchar
  );
  
  CREATE TABLE "_learn_pages_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"parent_id" integer,
  	"version_title" varchar,
  	"version_slug" varchar,
  	"version_locale" varchar,
  	"version_application_slug" varchar,
  	"version_excerpt" varchar,
  	"version_content" varchar,
  	"version_seo_title" varchar,
  	"version_seo_description" varchar,
  	"version_seo_canonical_path" varchar,
  	"version_seo_no_index" boolean DEFAULT false,
  	"version_source_asset_id" varchar,
  	"version_source_application_id" varchar,
  	"version_lantern_document_key" varchar,
  	"version_lantern_content_sha256" varchar,
  	"version_lantern_last_action_key" varchar,
  	"version_archived_at" timestamp(3) with time zone,
  	"version_archive_reason" varchar,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__learn_pages_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  CREATE TABLE "payload_kv" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"key" varchar NOT NULL,
  	"data" jsonb NOT NULL
  );
  
  CREATE TABLE "payload_locked_documents" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"global_slug" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "payload_locked_documents_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"users_id" integer,
  	"media_id" integer,
  	"learn_pages_id" integer
  );
  
  CREATE TABLE "payload_preferences" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"key" varchar,
  	"value" jsonb,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "payload_preferences_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"users_id" integer
  );
  
  CREATE TABLE "payload_migrations" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar,
  	"batch" numeric,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "users_sessions" ADD CONSTRAINT "users_sessions_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "learn_pages_media" ADD CONSTRAINT "learn_pages_media_media_id_id_media_id_fk" FOREIGN KEY ("media_id_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "learn_pages_media" ADD CONSTRAINT "learn_pages_media_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."learn_pages"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_learn_pages_v_version_media" ADD CONSTRAINT "_learn_pages_v_version_media_media_id_id_media_id_fk" FOREIGN KEY ("media_id_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_learn_pages_v_version_media" ADD CONSTRAINT "_learn_pages_v_version_media_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_learn_pages_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_learn_pages_v" ADD CONSTRAINT "_learn_pages_v_parent_id_learn_pages_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."learn_pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_locked_documents"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_media_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_learn_pages_fk" FOREIGN KEY ("learn_pages_id") REFERENCES "public"."learn_pages"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_preferences"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "users_sessions_order_idx" ON "users_sessions" USING btree ("_order");
  CREATE INDEX "users_sessions_parent_id_idx" ON "users_sessions" USING btree ("_parent_id");
  CREATE INDEX "users_updated_at_idx" ON "users" USING btree ("updated_at");
  CREATE INDEX "users_created_at_idx" ON "users" USING btree ("created_at");
  CREATE UNIQUE INDEX "users_email_idx" ON "users" USING btree ("email");
  CREATE INDEX "media_application_id_idx" ON "media" USING btree ("application_id");
  CREATE UNIQUE INDEX "media_lantern_media_key_idx" ON "media" USING btree ("lantern_media_key");
  CREATE INDEX "media_content_sha256_idx" ON "media" USING btree ("content_sha256");
  CREATE INDEX "media_updated_at_idx" ON "media" USING btree ("updated_at");
  CREATE INDEX "media_created_at_idx" ON "media" USING btree ("created_at");
  CREATE UNIQUE INDEX "media_filename_idx" ON "media" USING btree ("filename");
  CREATE INDEX "learn_pages_media_order_idx" ON "learn_pages_media" USING btree ("_order");
  CREATE INDEX "learn_pages_media_parent_id_idx" ON "learn_pages_media" USING btree ("_parent_id");
  CREATE INDEX "learn_pages_media_media_id_idx" ON "learn_pages_media" USING btree ("media_id_id");
  CREATE INDEX "learn_pages_slug_idx" ON "learn_pages" USING btree ("slug");
  CREATE INDEX "learn_pages_locale_idx" ON "learn_pages" USING btree ("locale");
  CREATE INDEX "learn_pages_application_slug_idx" ON "learn_pages" USING btree ("application_slug");
  CREATE INDEX "learn_pages_source_asset_id_idx" ON "learn_pages" USING btree ("source_asset_id");
  CREATE INDEX "learn_pages_source_application_id_idx" ON "learn_pages" USING btree ("source_application_id");
  CREATE UNIQUE INDEX "learn_pages_lantern_document_key_idx" ON "learn_pages" USING btree ("lantern_document_key");
  CREATE INDEX "learn_pages_lantern_content_sha256_idx" ON "learn_pages" USING btree ("lantern_content_sha256");
  CREATE INDEX "learn_pages_lantern_last_action_key_idx" ON "learn_pages" USING btree ("lantern_last_action_key");
  CREATE INDEX "learn_pages_archived_at_idx" ON "learn_pages" USING btree ("archived_at");
  CREATE INDEX "learn_pages_updated_at_idx" ON "learn_pages" USING btree ("updated_at");
  CREATE INDEX "learn_pages_created_at_idx" ON "learn_pages" USING btree ("created_at");
  CREATE INDEX "learn_pages__status_idx" ON "learn_pages" USING btree ("_status");
  CREATE INDEX "_learn_pages_v_version_media_order_idx" ON "_learn_pages_v_version_media" USING btree ("_order");
  CREATE INDEX "_learn_pages_v_version_media_parent_id_idx" ON "_learn_pages_v_version_media" USING btree ("_parent_id");
  CREATE INDEX "_learn_pages_v_version_media_media_id_idx" ON "_learn_pages_v_version_media" USING btree ("media_id_id");
  CREATE INDEX "_learn_pages_v_parent_idx" ON "_learn_pages_v" USING btree ("parent_id");
  CREATE INDEX "_learn_pages_v_version_version_slug_idx" ON "_learn_pages_v" USING btree ("version_slug");
  CREATE INDEX "_learn_pages_v_version_version_locale_idx" ON "_learn_pages_v" USING btree ("version_locale");
  CREATE INDEX "_learn_pages_v_version_version_application_slug_idx" ON "_learn_pages_v" USING btree ("version_application_slug");
  CREATE INDEX "_learn_pages_v_version_version_source_asset_id_idx" ON "_learn_pages_v" USING btree ("version_source_asset_id");
  CREATE INDEX "_learn_pages_v_version_version_source_application_id_idx" ON "_learn_pages_v" USING btree ("version_source_application_id");
  CREATE INDEX "_learn_pages_v_version_version_lantern_document_key_idx" ON "_learn_pages_v" USING btree ("version_lantern_document_key");
  CREATE INDEX "_learn_pages_v_version_version_lantern_content_sha256_idx" ON "_learn_pages_v" USING btree ("version_lantern_content_sha256");
  CREATE INDEX "_learn_pages_v_version_version_lantern_last_action_key_idx" ON "_learn_pages_v" USING btree ("version_lantern_last_action_key");
  CREATE INDEX "_learn_pages_v_version_version_archived_at_idx" ON "_learn_pages_v" USING btree ("version_archived_at");
  CREATE INDEX "_learn_pages_v_version_version_updated_at_idx" ON "_learn_pages_v" USING btree ("version_updated_at");
  CREATE INDEX "_learn_pages_v_version_version_created_at_idx" ON "_learn_pages_v" USING btree ("version_created_at");
  CREATE INDEX "_learn_pages_v_version_version__status_idx" ON "_learn_pages_v" USING btree ("version__status");
  CREATE INDEX "_learn_pages_v_created_at_idx" ON "_learn_pages_v" USING btree ("created_at");
  CREATE INDEX "_learn_pages_v_updated_at_idx" ON "_learn_pages_v" USING btree ("updated_at");
  CREATE INDEX "_learn_pages_v_latest_idx" ON "_learn_pages_v" USING btree ("latest");
  CREATE UNIQUE INDEX "payload_kv_key_idx" ON "payload_kv" USING btree ("key");
  CREATE INDEX "payload_locked_documents_global_slug_idx" ON "payload_locked_documents" USING btree ("global_slug");
  CREATE INDEX "payload_locked_documents_updated_at_idx" ON "payload_locked_documents" USING btree ("updated_at");
  CREATE INDEX "payload_locked_documents_created_at_idx" ON "payload_locked_documents" USING btree ("created_at");
  CREATE INDEX "payload_locked_documents_rels_order_idx" ON "payload_locked_documents_rels" USING btree ("order");
  CREATE INDEX "payload_locked_documents_rels_parent_idx" ON "payload_locked_documents_rels" USING btree ("parent_id");
  CREATE INDEX "payload_locked_documents_rels_path_idx" ON "payload_locked_documents_rels" USING btree ("path");
  CREATE INDEX "payload_locked_documents_rels_users_id_idx" ON "payload_locked_documents_rels" USING btree ("users_id");
  CREATE INDEX "payload_locked_documents_rels_media_id_idx" ON "payload_locked_documents_rels" USING btree ("media_id");
  CREATE INDEX "payload_locked_documents_rels_learn_pages_id_idx" ON "payload_locked_documents_rels" USING btree ("learn_pages_id");
  CREATE INDEX "payload_preferences_key_idx" ON "payload_preferences" USING btree ("key");
  CREATE INDEX "payload_preferences_updated_at_idx" ON "payload_preferences" USING btree ("updated_at");
  CREATE INDEX "payload_preferences_created_at_idx" ON "payload_preferences" USING btree ("created_at");
  CREATE INDEX "payload_preferences_rels_order_idx" ON "payload_preferences_rels" USING btree ("order");
  CREATE INDEX "payload_preferences_rels_parent_idx" ON "payload_preferences_rels" USING btree ("parent_id");
  CREATE INDEX "payload_preferences_rels_path_idx" ON "payload_preferences_rels" USING btree ("path");
  CREATE INDEX "payload_preferences_rels_users_id_idx" ON "payload_preferences_rels" USING btree ("users_id");
  CREATE INDEX "payload_migrations_updated_at_idx" ON "payload_migrations" USING btree ("updated_at");
  CREATE INDEX "payload_migrations_created_at_idx" ON "payload_migrations" USING btree ("created_at");`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "users_sessions" CASCADE;
  DROP TABLE "users" CASCADE;
  DROP TABLE "media" CASCADE;
  DROP TABLE "learn_pages_media" CASCADE;
  DROP TABLE "learn_pages" CASCADE;
  DROP TABLE "_learn_pages_v_version_media" CASCADE;
  DROP TABLE "_learn_pages_v" CASCADE;
  DROP TABLE "payload_kv" CASCADE;
  DROP TABLE "payload_locked_documents" CASCADE;
  DROP TABLE "payload_locked_documents_rels" CASCADE;
  DROP TABLE "payload_preferences" CASCADE;
  DROP TABLE "payload_preferences_rels" CASCADE;
  DROP TABLE "payload_migrations" CASCADE;
  DROP TYPE "public"."enum_learn_pages_media_placement";
  DROP TYPE "public"."enum_learn_pages_status";
  DROP TYPE "public"."enum__learn_pages_v_version_media_placement";
  DROP TYPE "public"."enum__learn_pages_v_version_status";`);
}
