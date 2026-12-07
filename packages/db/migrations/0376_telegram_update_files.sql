ALTER TABLE "telegram_updates" ADD COLUMN "file_id" text;--> statement-breakpoint
ALTER TABLE "telegram_updates" ADD COLUMN "file_name" text;--> statement-breakpoint
ALTER TABLE "telegram_updates" ADD COLUMN "file_type" text;--> statement-breakpoint
ALTER TABLE "telegram_updates" ADD COLUMN "file_size" bigint;