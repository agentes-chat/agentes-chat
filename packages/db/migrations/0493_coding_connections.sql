-- deploy-safe: 0485 and this change ship together. No released server reads maestri_links.
ALTER TABLE "maestri_links" RENAME TO "coding_connections";
--> statement-breakpoint
-- Preserve ids and ownership on installations that ran 0485 before the shared table.
ALTER TABLE "coding_connections" ADD COLUMN "provider" text DEFAULT 'maestri' NOT NULL;
--> statement-breakpoint
-- deploy-safe: every writer supplies its app id. The initial default only labels existing pairings.
ALTER TABLE "coding_connections" ALTER COLUMN "provider" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "coding_connections" ADD CONSTRAINT "coding_connections_orgId_provider_machineId_unique" UNIQUE("org_id","provider","machine_id");
--> statement-breakpoint
-- deploy-safe: the per-app unique constraint above now protects concurrent pairing.
ALTER TABLE "coding_connections" DROP CONSTRAINT "maestri_links_orgId_machineId_unique";
--> statement-breakpoint
-- deploy-safe: only the constraint names change. Existing foreign keys keep enforcing ownership throughout.
ALTER TABLE "coding_connections" RENAME CONSTRAINT "maestri_links_pkey" TO "coding_connections_pkey";
--> statement-breakpoint
-- deploy-safe: no released server uses the old constraint name.
ALTER TABLE "coding_connections" RENAME CONSTRAINT "maestri_links_org_id_organizations_id_fk" TO "coding_connections_org_id_organizations_id_fk";
--> statement-breakpoint
-- deploy-safe: no released server uses the old constraint name.
ALTER TABLE "coding_connections" RENAME CONSTRAINT "maestri_links_owner_user_id_users_id_fk" TO "coding_connections_owner_user_id_users_id_fk";
--> statement-breakpoint
-- deploy-safe: no released server uses the old constraint name.
ALTER TABLE "coding_connections" RENAME CONSTRAINT "maestri_links_org_id_machine_id_machines_org_id_id_fk" TO "coding_connections_org_id_machine_id_machines_org_id_id_fk";
