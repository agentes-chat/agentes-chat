ALTER TABLE "external_agent_wakes" ADD COLUMN "context_sources" jsonb;--> statement-breakpoint
ALTER TABLE "external_agents" ADD COLUMN "identity_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "t3_bindings" ADD COLUMN "project_id" text;