ALTER TABLE "workspace_app_accounts" ADD COLUMN "agreed_fields" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
-- Whoever lent an account before this is taken to have agreed to what was approved of it by then.
UPDATE "workspace_app_accounts" AS "a" SET "agreed_fields" = "r"."readable"
FROM "workspace_app_account_reach" AS "r"
WHERE "r"."app_id" = "a"."app_id" AND "r"."account" = "a"."account" AND "r"."own" AND "a"."person_user_id" IS NOT NULL;
