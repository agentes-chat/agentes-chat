ALTER TABLE "agents" ALTER COLUMN "wake_on_reply" SET DEFAULT true;
--> statement-breakpoint
UPDATE "agents" SET "wake_on_reply" = true WHERE NOT "wake_on_reply";
