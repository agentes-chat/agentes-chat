ALTER TABLE "vault_items" ADD COLUMN "addresses" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "vault_items" ADD COLUMN "addresses_learned" boolean DEFAULT false NOT NULL;