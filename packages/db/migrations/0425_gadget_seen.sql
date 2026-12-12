CREATE TABLE "gadget_seen" (
	"org_id" uuid NOT NULL,
	"gadget_id" uuid NOT NULL,
	"decision_id" text NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gadget_seen_gadget_id_decision_id_pk" PRIMARY KEY("gadget_id","decision_id")
);
--> statement-breakpoint
ALTER TABLE "gadget_seen" ADD CONSTRAINT "gadget_seen_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gadget_seen" ADD CONSTRAINT "gadget_seen_gadget_id_gadgets_id_fk" FOREIGN KEY ("gadget_id") REFERENCES "public"."gadgets"("id") ON DELETE cascade ON UPDATE no action;