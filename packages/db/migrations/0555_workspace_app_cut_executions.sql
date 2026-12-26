ALTER TABLE "workspace_app_execution_work" ADD COLUMN "was_cut" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_app_executions" ADD COLUMN "cut_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_app_executions" ADD COLUMN "cut_until" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "workspace_app_executions_cut" ON "workspace_app_executions" USING btree ("app_id","cut_until") WHERE "workspace_app_executions"."cut_from" is not null;