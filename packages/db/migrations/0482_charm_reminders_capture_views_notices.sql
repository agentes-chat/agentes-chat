CREATE TABLE "charm_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"gadget_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"place" text,
	"arrived" boolean,
	"at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "charm_events_kind" CHECK ("charm_events"."kind" in ('place', 'wake')),
	CONSTRAINT "charm_events_place" CHECK ("charm_events"."place" in ('casa', 'trabalho'))
);
--> statement-breakpoint
CREATE TABLE "charm_notices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"text" text NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "charm_recording_segments" (
	"recording_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"said_at" timestamp with time zone,
	"offset_ms" integer,
	"duration_ms" integer NOT NULL,
	"state" text NOT NULL,
	"clip_id" uuid,
	"storage_config_id" uuid,
	"held_blob_key" text,
	"text" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "charm_recording_segments_recording_id_seq_pk" PRIMARY KEY("recording_id","seq"),
	CONSTRAINT "charm_recording_segments_state" CHECK ("charm_recording_segments"."state" in ('held', 'pending', 'done', 'dropped'))
);
--> statement-breakpoint
CREATE TABLE "charm_recordings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"gadget_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"key" text NOT NULL,
	"state" text DEFAULT 'live' NOT NULL,
	"segments" integer,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recap_message_id" uuid,
	"title" text,
	"summary" text,
	"told_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "charm_recordings_state" CHECK ("charm_recordings"."state" in ('live', 'paused', 'ended'))
);
--> statement-breakpoint
CREATE TABLE "charm_reminders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"text" text NOT NULL,
	"at" timestamp with time zone,
	"set_for" timestamp with time zone,
	"place" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"missed_why" text,
	"snoozes" integer DEFAULT 0 NOT NULL,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "charm_reminders_place" CHECK ("charm_reminders"."place" in ('casa', 'trabalho')),
	CONSTRAINT "charm_reminders_rings" CHECK ("charm_reminders"."at" is not null or "charm_reminders"."place" is not null)
);
--> statement-breakpoint
CREATE TABLE "charm_views" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" jsonb NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gadgets" ADD COLUMN "notices" text;--> statement-breakpoint
ALTER TABLE "gadgets" ADD COLUMN "focus" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "gadgets" ADD COLUMN "morning" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "gadgets" ADD COLUMN "places" text[];--> statement-breakpoint
ALTER TABLE "charm_events" ADD CONSTRAINT "charm_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_events" ADD CONSTRAINT "charm_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_events" ADD CONSTRAINT "charm_events_gadget_id_gadgets_id_fk" FOREIGN KEY ("gadget_id") REFERENCES "public"."gadgets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_notices" ADD CONSTRAINT "charm_notices_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_notices" ADD CONSTRAINT "charm_notices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_notices" ADD CONSTRAINT "charm_notices_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_recording_segments" ADD CONSTRAINT "charm_recording_segments_recording_id_charm_recordings_id_fk" FOREIGN KEY ("recording_id") REFERENCES "public"."charm_recordings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_recording_segments" ADD CONSTRAINT "charm_recording_segments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_recordings" ADD CONSTRAINT "charm_recordings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_recordings" ADD CONSTRAINT "charm_recordings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_recordings" ADD CONSTRAINT "charm_recordings_gadget_id_gadgets_id_fk" FOREIGN KEY ("gadget_id") REFERENCES "public"."gadgets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_recordings" ADD CONSTRAINT "charm_recordings_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_reminders" ADD CONSTRAINT "charm_reminders_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_reminders" ADD CONSTRAINT "charm_reminders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_reminders" ADD CONSTRAINT "charm_reminders_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_views" ADD CONSTRAINT "charm_views_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_views" ADD CONSTRAINT "charm_views_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charm_views" ADD CONSTRAINT "charm_views_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "charm_events_gadget_id_kind_at_index" ON "charm_events" USING btree ("gadget_id","kind","at");--> statement-breakpoint
CREATE INDEX "charm_notices_org_id_user_id_created_at_index" ON "charm_notices" USING btree ("org_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "charm_recording_segments_org_id_index" ON "charm_recording_segments" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "charm_recordings_gadget_id_key_index" ON "charm_recordings" USING btree ("gadget_id","key");--> statement-breakpoint
CREATE INDEX "charm_recordings_state_last_activity_at_index" ON "charm_recordings" USING btree ("state","last_activity_at");--> statement-breakpoint
CREATE INDEX "charm_recordings_org_id_user_id_index" ON "charm_recordings" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE INDEX "charm_reminders_org_id_user_id_status_at_index" ON "charm_reminders" USING btree ("org_id","user_id","status","at");--> statement-breakpoint
CREATE INDEX "charm_views_org_id_user_id_updated_at_index" ON "charm_views" USING btree ("org_id","user_id","updated_at");--> statement-breakpoint
ALTER TABLE "gadgets" ADD CONSTRAINT "gadgets_notices" CHECK ("gadgets"."notices" in ('off', 'urgent', 'all'));