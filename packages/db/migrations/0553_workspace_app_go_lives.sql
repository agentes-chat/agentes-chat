CREATE TABLE "workspace_app_go_lives" (
	"version_id" uuid PRIMARY KEY NOT NULL,
	"id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"user_id" text,
	"runs_until" timestamp with time zone NOT NULL,
	"failed_at" timestamp with time zone,
	"why" text,
	"text" text,
	"file" text,
	"read_at" timestamp with time zone,
	"told_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "workspace_app_go_lives" ADD CONSTRAINT "workspace_app_go_lives_version_id_workspace_app_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."workspace_app_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_app_go_lives" ADD CONSTRAINT "workspace_app_go_lives_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_app_go_lives" ADD CONSTRAINT "workspace_app_go_lives_app_id_workspace_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."workspace_apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_app_go_lives" ADD CONSTRAINT "workspace_app_go_lives_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_app_go_lives_org_id_index" ON "workspace_app_go_lives" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "workspace_app_go_lives_app_id_index" ON "workspace_app_go_lives" USING btree ("app_id");--> statement-breakpoint
CREATE INDEX "workspace_app_go_lives_untold" ON "workspace_app_go_lives" USING btree ("runs_until") WHERE "workspace_app_go_lives"."read_at" is null and "workspace_app_go_lives"."told_at" is null;