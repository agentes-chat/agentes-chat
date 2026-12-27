CREATE TABLE "revoked_machine_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"revoked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_app_folders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"machine_id" uuid NOT NULL,
	"handle" text NOT NULL,
	"files" jsonb NOT NULL,
	"owed_at" timestamp with time zone,
	"asked_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	CONSTRAINT "workspace_app_folders_whose" UNIQUE("app_id","agent_id","machine_id")
);
--> statement-breakpoint
ALTER TABLE "workspace_app_folders" ADD CONSTRAINT "workspace_app_folders_agent_fk" FOREIGN KEY ("org_id","agent_id") REFERENCES "public"."agents"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_app_folders" ADD CONSTRAINT "workspace_app_folders_machine_fk" FOREIGN KEY ("org_id","machine_id") REFERENCES "public"."machines"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_app_folders_machine" ON "workspace_app_folders" USING btree ("org_id","machine_id");--> statement-breakpoint
CREATE INDEX "workspace_app_folders_agent" ON "workspace_app_folders" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "workspace_app_folders_owed" ON "workspace_app_folders" USING btree ("owed_at") WHERE "workspace_app_folders"."owed_at" is not null;