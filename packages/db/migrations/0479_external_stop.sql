ALTER TABLE "external_agent_wakes" ADD COLUMN "requester_user_id" uuid;--> statement-breakpoint
ALTER TABLE "external_agent_wakes" ADD COLUMN "cancelled_at" timestamp with time zone;