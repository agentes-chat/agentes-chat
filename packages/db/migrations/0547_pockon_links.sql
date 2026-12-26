CREATE TABLE "pockon_links" (
	"grant_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"events_url" text NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"secret_wrapped_data_key" text NOT NULL,
	"secret_kek_id" text NOT NULL,
	"reach" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pockon_links" ADD CONSTRAINT "pockon_links_grant_id_app_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."app_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pockon_links" ADD CONSTRAINT "pockon_links_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pockon_links" ADD CONSTRAINT "pockon_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pockon_links_org_id_user_id_index" ON "pockon_links" USING btree ("org_id","user_id");