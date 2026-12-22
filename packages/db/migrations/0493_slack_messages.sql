-- Safe to run again: a database that ran this as 0375_slack_messages, 0397_slack_messages, 0402_slack_messages, 0404_slack_messages, 0407_slack_messages, 0412_slack_messages, 0419_slack_messages, 0423_slack_messages, 0433_slack_messages, 0441_slack_messages, 0449_slack_messages, 0455_slack_messages, 0466_slack_messages, 0469_slack_messages, 0470_slack_messages, 0478_slack_messages, 0479_slack_messages or 0485_slack_messages (the patch on an older upstream) already has it.
CREATE TABLE IF NOT EXISTS "slack_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"channel_type" text NOT NULL,
	"ts" text NOT NULL,
	"thread_ts" text,
	"sender_id" text,
	"text" text,
	"kind" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_messages_connectionId_channelId_ts_unique" UNIQUE("connection_id","channel_id","ts")
);
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "slack_messages" ADD CONSTRAINT "slack_messages_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "slack_messages" ADD CONSTRAINT "slack_messages_connection_id_connector_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connector_connections"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_messages_connection_id_channel_id_received_at_index" ON "slack_messages" USING btree ("connection_id","channel_id","received_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_messages_received_at_index" ON "slack_messages" USING btree ("received_at");