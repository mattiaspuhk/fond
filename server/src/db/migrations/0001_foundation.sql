CREATE TABLE "extractions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"post_id" uuid NOT NULL,
	"status" text NOT NULL,
	"is_current" boolean DEFAULT false NOT NULL,
	"pipeline_version" text NOT NULL,
	"content_version" integer NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"title" text,
	"summary" text,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"data" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "extractions_status_check" CHECK ("extractions"."status" in ('pending', 'done', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "post_keys" (
	"key" text PRIMARY KEY NOT NULL,
	"post_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"platform" text NOT NULL,
	"platform_post_id" text,
	"shortcode" text,
	"url" text,
	"author_handle" text,
	"caption" text,
	"caption_complete" boolean,
	"media_kind" text,
	"media_url" text,
	"media_url_at" timestamp with time zone,
	"content_version" integer DEFAULT 1 NOT NULL,
	"first_payload" jsonb,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posts_platform_check" CHECK ("posts"."platform" in ('instagram', 'tiktok', 'web'))
);
--> statement-breakpoint
CREATE TABLE "saves" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"source" text NOT NULL,
	"category" text,
	"note" text,
	"done_at" timestamp with time zone,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "saves_user_post" UNIQUE("user_id","post_id"),
	CONSTRAINT "saves_source_check" CHECK ("saves"."source" in ('ig_dm', 'share_sheet', 'import'))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ig_sender_id" text,
	"ig_username" text,
	"apple_sub" text,
	"welcomed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_ig_sender_id_unique" UNIQUE("ig_sender_id"),
	CONSTRAINT "users_apple_sub_unique" UNIQUE("apple_sub")
);
--> statement-breakpoint
ALTER TABLE "webhook_events" ADD COLUMN "processed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD COLUMN "process_error" text;--> statement-breakpoint
ALTER TABLE "extractions" ADD CONSTRAINT "extractions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_keys" ADD CONSTRAINT "post_keys_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saves" ADD CONSTRAINT "saves_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saves" ADD CONSTRAINT "saves_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "extractions_one_current" ON "extractions" USING btree ("post_id") WHERE "extractions"."is_current";--> statement-breakpoint
CREATE INDEX "extractions_post_id" ON "extractions" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "post_keys_post_id" ON "post_keys" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "saves_post_id" ON "saves" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "webhook_events_unprocessed" ON "webhook_events" USING btree ("received_at") WHERE "webhook_events"."processed_at" is null;