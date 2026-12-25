CREATE TABLE "agent_mail_reads" (
	"org_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"read_at" timestamp with time zone,
	"unread" boolean DEFAULT false NOT NULL,
	CONSTRAINT "agent_mail_reads_thread_id_user_id_pk" PRIMARY KEY("thread_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "agent_mail_spam_senders" (
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"address" text NOT NULL,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_mail_spam_senders_agent_id_address_pk" PRIMARY KEY("agent_id","address")
);
--> statement-breakpoint
ALTER TABLE "agent_mail_domains" ADD COLUMN "name_servers" text[];--> statement-breakpoint
ALTER TABLE "agent_mail_items" ADD COLUMN "set_aside" jsonb;--> statement-breakpoint
ALTER TABLE "agent_mail_items" ADD COLUMN "stored_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "agent_mail_reads_org_id_user_id_index" ON "agent_mail_reads" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE INDEX "agent_mail_spam_senders_org_id_index" ON "agent_mail_spam_senders" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "agent_mail_items_unread" ON "agent_mail_items" USING btree ("agent_id","stored_at","thread_id","state") WHERE "agent_mail_items"."stored_at" is not null;--> statement-breakpoint
CREATE INDEX "agent_mail_items_run_id_index" ON "agent_mail_items" USING btree ("run_id") WHERE "agent_mail_items"."run_id" is not null;--> statement-breakpoint
CREATE INDEX "agent_mail_items_newest" ON "agent_mail_items" USING btree ("agent_id","at","id") WHERE "agent_mail_items"."state" <> 'held';--> statement-breakpoint
CREATE INDEX "agent_mail_items_held" ON "agent_mail_items" USING btree ("agent_id","at") WHERE "agent_mail_items"."state" = 'held';--> statement-breakpoint
-- After the indexes: writes to the tables these name wait from here to the end.
ALTER TABLE "agent_mail_reads" ADD CONSTRAINT "agent_mail_reads_thread_id_agent_mail_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_mail_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_reads" ADD CONSTRAINT "agent_mail_reads_member_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_spam_senders" ADD CONSTRAINT "agent_mail_spam_senders_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_spam_senders" ADD CONSTRAINT "agent_mail_spam_senders_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mail_spam_senders" ADD CONSTRAINT "agent_mail_spam_senders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Last: nobody reads or writes a run while this transaction holds the table.
ALTER TABLE "agent_runs" ADD COLUMN "mail_set_aside" boolean DEFAULT false NOT NULL;