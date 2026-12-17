CREATE TABLE "share_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"content_type" text,
	"raw_body" text NOT NULL,
	"parsed" jsonb,
	"headers" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"signature_valid" boolean NOT NULL,
	"signed_with" text,
	"object" text,
	"payload" jsonb NOT NULL,
	"headers" jsonb NOT NULL,
	"raw_body" text NOT NULL
);
