CREATE TABLE "place_corrections" (
	"save_id" uuid NOT NULL,
	"found_name" text NOT NULL,
	"name" text,
	"city" text,
	"apple_place_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "place_corrections_save_id_found_name_pk" PRIMARY KEY("save_id","found_name"),
	CONSTRAINT "place_corrections_not_empty" CHECK ("place_corrections"."name" is not null or "place_corrections"."city" is not null)
);
--> statement-breakpoint
ALTER TABLE "place_corrections" ADD CONSTRAINT "place_corrections_save_id_saves_id_fk" FOREIGN KEY ("save_id") REFERENCES "public"."saves"("id") ON DELETE cascade ON UPDATE no action;