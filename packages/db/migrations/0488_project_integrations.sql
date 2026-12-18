CREATE TABLE "project_integrations" (
	"org_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"connection_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"remote_project" text NOT NULL,
	"mode" text NOT NULL,
	"state" text DEFAULT 'paused' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"settings" jsonb NOT NULL,
	"cursor" text,
	"last_success" timestamp with time zone,
	CONSTRAINT "project_integrations_org_id_provider_connection_id_project_id_pk" PRIMARY KEY("org_id","provider","connection_id","project_id"),
	CONSTRAINT "project_integrations_orgId_provider_connectionId_remoteProject_unique" UNIQUE("org_id","provider","connection_id","remote_project")
);
--> statement-breakpoint
CREATE TABLE "project_item_links" (
	"org_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"connection_id" text NOT NULL,
	"remote_project" text NOT NULL,
	"item_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"fields" jsonb NOT NULL,
	CONSTRAINT "project_item_links_org_id_provider_connection_id_remote_project_item_id_pk" PRIMARY KEY("org_id","provider","connection_id","remote_project","item_id")
);
--> statement-breakpoint
CREATE TABLE "project_sync_events" (
	"org_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"connection_id" text NOT NULL,
	"delivery" text NOT NULL,
	"resource_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"origin" text NOT NULL,
	"checkpoint" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_sync_events_org_id_provider_connection_id_delivery_pk" PRIMARY KEY("org_id","provider","connection_id","delivery")
);
--> statement-breakpoint
CREATE TABLE "task_external_links" (
	"org_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"connection_id" text NOT NULL,
	"task_id" uuid NOT NULL,
	"resource_id" text NOT NULL,
	"destination" text,
	"base" jsonb NOT NULL,
	"revision" text NOT NULL,
	CONSTRAINT "task_external_links_org_id_provider_connection_id_resource_id_pk" PRIMARY KEY("org_id","provider","connection_id","resource_id"),
	CONSTRAINT "task_external_links_orgId_taskId_unique" UNIQUE("org_id","task_id")
);
--> statement-breakpoint
ALTER TABLE "project_integrations" ADD CONSTRAINT "project_integrations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_integrations" ADD CONSTRAINT "project_integrations_project_id_issue_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."issue_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_item_links" ADD CONSTRAINT "project_item_links_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_sync_events" ADD CONSTRAINT "project_sync_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_task_id_issues_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;