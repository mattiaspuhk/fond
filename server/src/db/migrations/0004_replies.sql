CREATE TABLE "inbound_messages" (
	"mid" text PRIMARY KEY NOT NULL,
	"event_id" uuid,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"read_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbound_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"inbound_mid" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"meta_message_id" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbound_messages_once" UNIQUE("inbound_mid","kind"),
	CONSTRAINT "outbound_messages_status_check" CHECK ("outbound_messages"."status" in ('sending', 'waiting', 'sent', 'refused', 'unknown'))
);
--> statement-breakpoint
ALTER TABLE "saves" ADD COLUMN "reply_to" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "dm_opted_out_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_event_id_webhook_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."webhook_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_inbound_mid_inbound_messages_mid_fk" FOREIGN KEY ("inbound_mid") REFERENCES "public"."inbound_messages"("mid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbound_messages_user_id" ON "inbound_messages" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "outbound_messages_user_id" ON "outbound_messages" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "saves" ADD CONSTRAINT "saves_reply_to_inbound_messages_mid_fk" FOREIGN KEY ("reply_to") REFERENCES "public"."inbound_messages"("mid") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "saves_reply_to" ON "saves" USING btree ("reply_to");