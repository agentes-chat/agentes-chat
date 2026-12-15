CREATE TABLE "message_receipts" (
	"org_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"version" timestamp (3) with time zone NOT NULL,
	"user_id" text NOT NULL,
	"delivered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "message_receipts_org_id_message_id_version_user_id_pk" PRIMARY KEY("org_id","message_id","version","user_id")
);
--> statement-breakpoint
CREATE TABLE "message_versions" (
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"version" timestamp (3) with time zone NOT NULL,
	"readers" text[] NOT NULL,
	"body" text,
	"attachments" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	CONSTRAINT "message_versions_org_id_message_id_version_pk" PRIMARY KEY("org_id","message_id","version")
);
--> statement-breakpoint
CREATE TABLE "receipt_preferences" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message_receipts" ADD CONSTRAINT "message_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_receipts" ADD CONSTRAINT "message_receipts_org_id_message_id_version_message_versions_org_id_message_id_version_fk" FOREIGN KEY ("org_id","message_id","version") REFERENCES "public"."message_versions"("org_id","message_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_versions" ADD CONSTRAINT "message_versions_org_id_channel_id_channels_org_id_id_fk" FOREIGN KEY ("org_id","channel_id") REFERENCES "public"."channels"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_preferences" ADD CONSTRAINT "receipt_preferences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_receipts_user_id_org_id_index" ON "message_receipts" USING btree ("user_id","org_id");--> statement-breakpoint
CREATE INDEX "message_versions_org_id_channel_id_index" ON "message_versions" USING btree ("org_id","channel_id");
--> statement-breakpoint
CREATE FUNCTION message_version_audience() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.deleted_at IS NOT NULL OR NEW.audience IS NOT NULL THEN
    DELETE FROM message_versions WHERE org_id = OLD.org_id AND message_id = OLD.id;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.edited_at IS NOT DISTINCT FROM OLD.edited_at THEN RETURN NULL; END IF;
  INSERT INTO message_versions(org_id,channel_id,message_id,version,readers)
  SELECT NEW.org_id,NEW.channel_id,NEW.id,date_trunc('milliseconds', coalesce(NEW.edited_at, NEW.created_at)),
    array(select cm.user_id from channel_members cm where cm.channel_id=NEW.channel_id
      and cm.org_id=NEW.org_id and cm.user_id is not null)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER message_version_snapshot AFTER INSERT OR UPDATE OF edited_at, deleted_at, audience OR DELETE ON messages
  FOR EACH ROW EXECUTE FUNCTION message_version_audience();
