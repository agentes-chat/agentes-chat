-- Charms, the voice gadgets (ADR 0295). Written to run again where a test instance already made these tables under
-- earlier migrations: every statement repeats safely, and on a new database it makes the same schema.
CREATE TABLE IF NOT EXISTS "gadget_invites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"requester_ip" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "gadget_pair_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid,
	"user_id" text,
	"device_code_hash" text NOT NULL,
	"user_code" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"firmware" text DEFAULT '' NOT NULL,
	"requester_ip" text DEFAULT '' NOT NULL,
	"gadget_id" uuid,
	"invite_id" uuid,
	"last_polled_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gadget_pair_codes_deviceCodeHash_unique" UNIQUE("device_code_hash")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "gadgets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"firmware" text DEFAULT '' NOT NULL,
	"board" text DEFAULT '' NOT NULL,
	"token_hash" text,
	"last_seen_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gadgets_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "voice" text;--> statement-breakpoint
-- deploy-safe: the same constraint, put back at once, on a table this release made
ALTER TABLE "gadget_invites" DROP CONSTRAINT IF EXISTS "gadget_invites_org_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "gadget_invites" ADD CONSTRAINT "gadget_invites_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- deploy-safe: the same constraint, put back at once, on a table this release made
ALTER TABLE "gadget_invites" DROP CONSTRAINT IF EXISTS "gadget_invites_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "gadget_invites" ADD CONSTRAINT "gadget_invites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- deploy-safe: the same constraint, put back at once, on a table this release made
ALTER TABLE "gadget_pair_codes" DROP CONSTRAINT IF EXISTS "gadget_pair_codes_org_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "gadget_pair_codes" ADD CONSTRAINT "gadget_pair_codes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- deploy-safe: the same constraint, put back at once, on a table this release made
ALTER TABLE "gadget_pair_codes" DROP CONSTRAINT IF EXISTS "gadget_pair_codes_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "gadget_pair_codes" ADD CONSTRAINT "gadget_pair_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- deploy-safe: the same constraint, put back at once, on a table this release made
ALTER TABLE "gadget_pair_codes" DROP CONSTRAINT IF EXISTS "gadget_pair_codes_invite_id_gadget_invites_id_fk";--> statement-breakpoint
ALTER TABLE "gadget_pair_codes" ADD CONSTRAINT "gadget_pair_codes_invite_id_gadget_invites_id_fk" FOREIGN KEY ("invite_id") REFERENCES "public"."gadget_invites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- deploy-safe: the same constraint, put back at once, on a table this release made
ALTER TABLE "gadgets" DROP CONSTRAINT IF EXISTS "gadgets_org_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "gadgets" ADD CONSTRAINT "gadgets_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- deploy-safe: the same constraint, put back at once, on a table this release made
ALTER TABLE "gadgets" DROP CONSTRAINT IF EXISTS "gadgets_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "gadgets" ADD CONSTRAINT "gadgets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gadget_invites_user_id_created_at_index" ON "gadget_invites" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gadget_invites_requester_ip_expires_at_index" ON "gadget_invites" USING btree ("requester_ip","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "gadget_pair_codes_pending_user_code" ON "gadget_pair_codes" USING btree ("user_code") WHERE "gadget_pair_codes"."status" = 'pending';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gadget_pair_codes_requester_ip_created_at_index" ON "gadget_pair_codes" USING btree ("requester_ip","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gadgets_org_id_user_id_index" ON "gadgets" USING btree ("org_id","user_id");--> statement-breakpoint
-- deploy-safe: the new check allows all the old one did, and the previous version never writes 'voice_out'
ALTER TABLE "instance_secrets" DROP CONSTRAINT IF EXISTS "instance_secrets_name";--> statement-breakpoint
ALTER TABLE "instance_secrets" ADD CONSTRAINT "instance_secrets_name" CHECK ("instance_secrets"."name" in ('typesafe', 'giphy', 'speech', 'github_app', 'voice_out'));