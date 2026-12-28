DROP INDEX "wiki_git_syncs_org";--> statement-breakpoint
ALTER TABLE "wiki_git_runs" ADD COLUMN "moved" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "wiki_git_syncs" ADD COLUMN "folder" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "wiki_git_syncs" ADD COLUMN "shares_limited" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "wiki_git_syncs_folder" ON "wiki_git_syncs" USING btree ("org_id","folder");