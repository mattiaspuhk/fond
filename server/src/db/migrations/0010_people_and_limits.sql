CREATE TABLE "deletions" (
	"code" text PRIMARY KEY NOT NULL,
	"sender_hash" text,
	"found" boolean NOT NULL,
	"deleted_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "waits_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD COLUMN "sender_ids" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE INDEX "deletions_sender_hash" ON "deletions" USING btree ("sender_hash");--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usage_events_created_at" ON "usage_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "usage_events_user_id" ON "usage_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE VIEW "public"."costs_by_week" AS (
  select week, sum(cost) as cost_usd, sum(saves)::int as saves, sum(posts_read)::int as posts_read,
    sum(cost) / nullif(sum(saves), 0) as per_save, sum(cost) / nullif(sum(posts_read), 0) as per_post_read
  from (
    select date_trunc('week', created_at at time zone 'UTC')::date as week, cost_usd as cost, 0 as saves, 0 as posts_read from usage_events
    union all
    select date_trunc('week', saved_at at time zone 'UTC')::date, 0, 1, 0 from saves
    union all
    select date_trunc('week', completed_at at time zone 'UTC')::date, 0, 0, count(distinct post_id) from extractions where completed_at is not null group by 1
  ) counted
  group by week
);--> statement-breakpoint
-- Written by hand: who is in the deliveries that are here already. New ones get this from src/instagram/people.ts.
UPDATE "webhook_events" SET "sender_ids" = found.ids
FROM (
  SELECT e.id, array_agg(DISTINCT person.id) AS ids
  FROM "webhook_events" e
  CROSS JOIN LATERAL jsonb_path_query(e.payload, 'lax $.entry[*]') AS entry
  CROSS JOIN LATERAL jsonb_path_query(entry, 'lax $.messaging[*]') AS message
  CROSS JOIN LATERAL (VALUES (message #>> '{sender,id}'), (message #>> '{recipient,id}')) AS person(id)
  WHERE person.id IS NOT NULL AND person.id IS DISTINCT FROM entry ->> 'id'
  GROUP BY e.id
) found
WHERE found.id = "webhook_events".id;
