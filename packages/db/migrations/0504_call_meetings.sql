CREATE TABLE "call_meetings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"call_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"by_user_id" text,
	"way" text NOT NULL,
	"platform" text,
	"link_enc" jsonb,
	"brief" text DEFAULT '' NOT NULL,
	"file_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"state" text DEFAULT 'starting' NOT NULL,
	"reason" text,
	"token_hash" text,
	"shown_file_id" uuid,
	"keep_transcript" boolean DEFAULT true NOT NULL,
	"message_id" uuid,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"joined_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "call_meetings_way" CHECK ("call_meetings"."way" in ('browser', 'guest')),
	CONSTRAINT "call_meetings_platform" CHECK ("call_meetings"."platform" in ('meet', 'teams', 'zoom')),
	CONSTRAINT "call_meetings_state" CHECK ("call_meetings"."state" in ('starting', 'waiting', 'in', 'ended')),
	CONSTRAINT "call_meetings_reason" CHECK ("call_meetings"."reason" in ('not_admitted', 'refused_by_host', 'refused_by_platform', 'sign_in_needed', 'check_needed', 'bots_blocked', 'removed', 'meeting_ended', 'asked_to_leave', 'alone', 'time_limit', 'lost', 'page_changed', 'left'))
);
--> statement-breakpoint
ALTER TABLE "call_meetings" ADD CONSTRAINT "call_meetings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_meetings" ADD CONSTRAINT "call_meetings_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_meetings" ADD CONSTRAINT "call_meetings_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_meetings" ADD CONSTRAINT "call_meetings_shown_file_id_artifacts_id_fk" FOREIGN KEY ("shown_file_id") REFERENCES "public"."artifacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_meetings" ADD CONSTRAINT "call_meetings_org_id_call_id_calls_org_id_id_fk" FOREIGN KEY ("org_id","call_id") REFERENCES "public"."calls"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "call_meetings_one_live" ON "call_meetings" USING btree ("call_id") WHERE "call_meetings"."state" <> 'ended';--> statement-breakpoint
CREATE UNIQUE INDEX "call_meetings_one_guest" ON "call_meetings" USING btree ("org_id") WHERE "call_meetings"."state" <> 'ended' and "call_meetings"."way" = 'guest';--> statement-breakpoint
CREATE INDEX "call_meetings_org_id_call_id_index" ON "call_meetings" USING btree ("org_id","call_id");--> statement-breakpoint
-- `bring_agents_out` is on for whoever may start calls: everyone who may post.
UPDATE "org_roles" SET "permissions" = array_append("permissions", 'bring_agents_out') WHERE 'post' = ANY("permissions") AND NOT ('bring_agents_out' = ANY("permissions"));
