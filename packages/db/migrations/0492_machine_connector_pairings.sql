ALTER TABLE "connector_connections" ADD COLUMN "machine_id" uuid;--> statement-breakpoint
ALTER TABLE "connector_connections" ADD CONSTRAINT "connector_connections_org_id_machine_id_machines_org_id_id_fk" FOREIGN KEY ("org_id","machine_id") REFERENCES "public"."machines"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connector_connections_active_service" ON "connector_connections" USING btree ("org_id","connector",coalesce("owner_user_id", '')) WHERE "connector_connections"."revoked_at" is null and "connector_connections"."machine_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "connector_connections_active_machine" ON "connector_connections" USING btree ("org_id","connector","machine_id") WHERE "connector_connections"."revoked_at" is null and "connector_connections"."machine_id" is not null;--> statement-breakpoint
-- deploy-safe: the active service index already enforces the old uniqueness rule on all service rows.
DROP INDEX "connector_connections_one_active";--> statement-breakpoint
ALTER TABLE "connector_connections" ADD CONSTRAINT "connector_connections_transport" CHECK (("connector_connections"."machine_id" is null and "connector_connections"."auth_type" <> 'machine' and "connector_connections"."connector" not like 'machine:%')
          or ("connector_connections"."machine_id" is not null and "connector_connections"."auth_type" = 'machine' and "connector_connections"."owner_user_id" is not null
            and "connector_connections"."connector" like 'machine:%' and "connector_connections"."server_url" = ''
            and "connector_connections"."secret_ciphertext" is null and "connector_connections"."wrapped_data_key" is null and "connector_connections"."kek_id" is null
            and "connector_connections"."oauth_client_id" is null and "connector_connections"."composio_account_id" is null));--> statement-breakpoint
-- Keep the exact pairing id referenced by tasks, agent preferences and the runner's local credential file.
INSERT INTO "connector_connections" (
  "id", "org_id", "connector", "machine_id", "owner_user_id", "created_by_user_id",
  "label", "tool_prefix", "auth_type", "server_url", "created_at", "updated_at"
)
SELECT "id", "org_id", 'machine:' || "provider", "machine_id", "owner_user_id", "owner_user_id",
       initcap("provider"), 'machine_' || replace("id"::text, '-', ''), 'machine', '', "created_at", "created_at"
FROM "coding_connections";--> statement-breakpoint
-- deploy-safe: this table was introduced in the same release. All its rows are now in connector_connections.
DROP TABLE "coding_connections";
