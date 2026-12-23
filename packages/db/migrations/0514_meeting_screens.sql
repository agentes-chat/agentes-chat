ALTER TABLE "call_meetings" ADD COLUMN "shown_agent_id" uuid;--> statement-breakpoint
ALTER TABLE "call_meetings" ADD COLUMN "may_show" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "call_meetings" ADD COLUMN "ask_ids" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "call_meetings" ADD CONSTRAINT "call_meetings_shown_agent_id_agents_id_fk" FOREIGN KEY ("shown_agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;