CREATE TABLE "custom_emojis" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"alias_of" uuid,
	"blob_key" text,
	"content_type" text,
	"animated" boolean DEFAULT false NOT NULL,
	"size" integer,
	"width" integer,
	"height" integer,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_emojis_orgId_name_unique" UNIQUE("org_id","name"),
	CONSTRAINT "custom_emojis_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "custom_emojis" ADD CONSTRAINT "custom_emojis_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_emojis" ADD CONSTRAINT "custom_emojis_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_emojis" ADD CONSTRAINT "custom_emojis_org_id_alias_of_custom_emojis_org_id_id_fk" FOREIGN KEY ("org_id","alias_of") REFERENCES "public"."custom_emojis"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "custom_emojis_org_id_alias_of_index" ON "custom_emojis" USING btree ("org_id","alias_of");