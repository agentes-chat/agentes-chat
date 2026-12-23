ALTER TABLE "agent_mail_items" ADD COLUMN "reply_to" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_mail_items" ADD COLUMN "member_id" text;--> statement-breakpoint
ALTER TABLE "agent_mail_items" ADD COLUMN "answers_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_mail_items_one_answer" ON "agent_mail_items" USING btree ("answers_id") WHERE "agent_mail_items"."state" = 'sending';