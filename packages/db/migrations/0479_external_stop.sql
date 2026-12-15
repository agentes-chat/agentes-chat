ALTER TABLE "external_agent_wakes" ADD COLUMN "requester_user_id" text;--> statement-breakpoint
ALTER TABLE "external_agent_wakes" ADD COLUMN "cancelled_at" timestamp with time zone;