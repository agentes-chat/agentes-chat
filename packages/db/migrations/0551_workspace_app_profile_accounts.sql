CREATE TABLE "workspace_app_profile_accounts" (
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"profile" text NOT NULL,
	"account" text NOT NULL,
	"account_key" text DEFAULT '' NOT NULL,
	"person_user_id" text,
	CONSTRAINT "workspace_app_profile_accounts_same" UNIQUE NULLS NOT DISTINCT("app_id","profile","account","account_key","person_user_id")
);
--> statement-breakpoint
ALTER TABLE "workspace_app_profile_accounts" ADD CONSTRAINT "workspace_app_profile_accounts_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_app_profile_accounts" ADD CONSTRAINT "workspace_app_profile_accounts_app_fk" FOREIGN KEY ("app_id") REFERENCES "public"."workspace_apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_app_profile_accounts_org" ON "workspace_app_profile_accounts" USING btree ("org_id");