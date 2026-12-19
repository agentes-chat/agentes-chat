CREATE TABLE "gadget_reach" (
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gadget_reach_org_id_user_id_agent_id_pk" PRIMARY KEY("org_id","user_id","agent_id")
);
--> statement-breakpoint
ALTER TABLE "gadget_reach" ADD CONSTRAINT "gadget_reach_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gadget_reach" ADD CONSTRAINT "gadget_reach_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gadget_reach" ADD CONSTRAINT "gadget_reach_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;