CREATE TABLE "hand_off_label_counters" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"last" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "hand_off_label" integer;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "closed_by_agent_id" uuid;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "close_reason" text;--> statement-breakpoint
ALTER TABLE "hand_off_label_counters" ADD CONSTRAINT "hand_off_label_counters_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_closed_by_agent_id_agents_id_fk" FOREIGN KEY ("closed_by_agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;