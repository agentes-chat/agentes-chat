CREATE TABLE "shown_apps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"machine_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"run_id" uuid,
	"name" text NOT NULL,
	"title" text NOT NULL,
	"port" integer NOT NULL,
	"start" text NOT NULL,
	"cwd" text,
	"last_opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"ended_by_user_id" text,
	"ended_note" text,
	"program_ended" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shown_apps_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "shown_apps" ADD CONSTRAINT "shown_apps_machine_id_machines_id_fk" FOREIGN KEY ("machine_id") REFERENCES "public"."machines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shown_apps" ADD CONSTRAINT "shown_apps_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shown_apps" ADD CONSTRAINT "shown_apps_org_id_agent_id_agents_org_id_id_fk" FOREIGN KEY ("org_id","agent_id") REFERENCES "public"."agents"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shown_apps_live_port" ON "shown_apps" USING btree ("org_id","agent_id","port") WHERE "shown_apps"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "shown_apps_org_id_agent_id_ended_at_index" ON "shown_apps" USING btree ("org_id","agent_id","ended_at");--> statement-breakpoint
CREATE INDEX "shown_apps_program" ON "shown_apps" USING btree ("machine_id") WHERE not "shown_apps"."program_ended";--> statement-breakpoint
CREATE INDEX "shown_apps_run_id_index" ON "shown_apps" USING btree ("run_id") WHERE "shown_apps"."run_id" is not null;