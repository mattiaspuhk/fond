CREATE TABLE "creator_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ig_account_id" text NOT NULL,
	"meta_user_id" text,
	"username" text NOT NULL,
	"access_token" text NOT NULL,
	"token_expires_at" timestamp with time zone,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_synced_at" timestamp with time zone,
	CONSTRAINT "creator_accounts_ig_account_id_unique" UNIQUE("ig_account_id")
);
--> statement-breakpoint
CREATE TABLE "creator_posts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"creator_account_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"media_id" text NOT NULL,
	"url" text NOT NULL,
	"caption" text,
	"comments" text[] DEFAULT '{}'::text[] NOT NULL,
	"posted_at" timestamp with time zone NOT NULL,
	"matched_by" text NOT NULL,
	"saved_by" integer,
	"before" jsonb,
	CONSTRAINT "creator_posts_post_id_unique" UNIQUE("post_id"),
	CONSTRAINT "creator_posts_matched_by_check" CHECK ("creator_posts"."matched_by" in ('shortcode', 'media_id'))
);
--> statement-breakpoint
CREATE TABLE "creator_sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"creator_account_id" uuid,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deletions" ADD COLUMN "creator" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "extractions" ADD COLUMN "creator_post_id" uuid;--> statement-breakpoint
ALTER TABLE "creator_posts" ADD CONSTRAINT "creator_posts_creator_account_id_creator_accounts_id_fk" FOREIGN KEY ("creator_account_id") REFERENCES "public"."creator_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_posts" ADD CONSTRAINT "creator_posts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_sessions" ADD CONSTRAINT "creator_sessions_creator_account_id_creator_accounts_id_fk" FOREIGN KEY ("creator_account_id") REFERENCES "public"."creator_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "creator_accounts_meta_user_id" ON "creator_accounts" USING btree ("meta_user_id");--> statement-breakpoint
CREATE INDEX "creator_posts_account_id" ON "creator_posts" USING btree ("creator_account_id");--> statement-breakpoint
CREATE INDEX "creator_sessions_account_id" ON "creator_sessions" USING btree ("creator_account_id");--> statement-breakpoint
ALTER TABLE "extractions" ADD CONSTRAINT "extractions_creator_post_id_creator_posts_id_fk" FOREIGN KEY ("creator_post_id") REFERENCES "public"."creator_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "extractions_creator_post_id" ON "extractions" USING btree ("creator_post_id");