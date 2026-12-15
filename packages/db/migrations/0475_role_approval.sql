ALTER TABLE "agent_hub_rules" ADD COLUMN "approver_role_id" uuid;--> statement-breakpoint
ALTER TABLE "external_approvals" ADD COLUMN "approver_role_id" uuid;