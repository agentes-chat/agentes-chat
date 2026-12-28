CREATE TABLE "connector_tool_lists" (
	"connection_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"version" timestamp with time zone NOT NULL,
	"listing" text,
	"print" text,
	"asked_at" timestamp with time zone NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	"check_at" timestamp with time zone NOT NULL,
	"list_at" timestamp with time zone NOT NULL,
	"heard" boolean DEFAULT false NOT NULL,
	"muted_until" timestamp with time zone,
	"turn" integer DEFAULT 0 NOT NULL,
	"answered_turn" integer DEFAULT 0 NOT NULL,
	"failing" boolean DEFAULT false NOT NULL,
	"down" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "connector_tool_lists" ADD CONSTRAINT "connector_tool_lists_connection_id_connector_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connector_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connector_tool_lists_org_id_index" ON "connector_tool_lists" USING btree ("org_id");