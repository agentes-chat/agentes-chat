-- What a person agreed to of their own account of an app is kept once for each person and account, where they answered
-- (`workspace_app_lending`): an account may be many, one for each of the app's keys.
ALTER TABLE "workspace_app_account_changes" ADD COLUMN "person_user_id" text;--> statement-breakpoint
ALTER TABLE "workspace_app_lending" ADD COLUMN "away" boolean;--> statement-breakpoint
ALTER TABLE "workspace_app_lending" ADD COLUMN "agreed_hosts" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_app_lending" ADD COLUMN "agreed_fields" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
-- The ones of a test were never lent: a test signs in for itself.
INSERT INTO "workspace_app_lending" ("org_id", "app_id", "user_id", "what", "away", "agreed_hosts", "agreed_fields")
SELECT a."org_id", a."app_id", a."person_user_id", 'account:' || a."account", a."away", a."agreed_hosts", a."agreed_fields"
FROM "workspace_app_accounts" a
JOIN "workspace_apps" w ON w."id" = a."app_id" AND w."test_of" IS NULL
WHERE a."person_user_id" IS NOT NULL AND a."key" = ''
ON CONFLICT ("app_id", "user_id", "what") DO UPDATE SET
  "away" = excluded."away", "agreed_hosts" = excluded."agreed_hosts", "agreed_fields" = excluded."agreed_fields";--> statement-breakpoint
-- deploy-safe: the table comes with this very release, so no version that runs beside it reads the column
ALTER TABLE "workspace_app_accounts" DROP COLUMN "away";--> statement-breakpoint
-- deploy-safe: the table comes with this very release, so no version that runs beside it reads the column
ALTER TABLE "workspace_app_accounts" DROP COLUMN "agreed_hosts";--> statement-breakpoint
-- deploy-safe: the table comes with this very release, so no version that runs beside it reads the column
ALTER TABLE "workspace_app_accounts" DROP COLUMN "agreed_fields";