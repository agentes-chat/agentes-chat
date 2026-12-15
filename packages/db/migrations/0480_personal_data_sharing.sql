CREATE TABLE "sharing_decisions" (
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"owner_id" text NOT NULL,
	"channel_id" uuid NOT NULL,
	"thread_id" uuid,
	"revision" integer NOT NULL,
	"readers" text[] NOT NULL,
	"content" text,
	"digest" text NOT NULL,
	"status" text NOT NULL,
	"message_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sharing_policies" (
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"policy" jsonb,
	"overrides" jsonb,
	"admin_limit" jsonb,
	CONSTRAINT "sharing_policies_org_id_agent_id_pk" PRIMARY KEY("org_id","agent_id")
);
--> statement-breakpoint
CREATE TABLE "sharing_sources" (
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"run_id" uuid PRIMARY KEY NOT NULL,
	"readers" text[] NOT NULL,
	"sources" jsonb NOT NULL,
	"revision" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sharing_decisions" ADD CONSTRAINT "sharing_decisions_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sharing_policies" ADD CONSTRAINT "sharing_policies_org_id_agent_id_agents_org_id_id_fk" FOREIGN KEY ("org_id","agent_id") REFERENCES "public"."agents"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sharing_sources" ADD CONSTRAINT "sharing_sources_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sharing_pending" ON "sharing_decisions" USING btree ("org_id","owner_id","status");--> statement-breakpoint
CREATE INDEX "sharing_by_run" ON "sharing_decisions" USING btree ("run_id");--> statement-breakpoint
-- The private execution bound is never widened. Track a second, monotonically
-- narrowing text bound for later reads, even when a run is already held.
-- deploy-safe: the original signature is restored in this transaction, and old writers never send sharingSource.
ALTER FUNCTION run_absorb_into(uuid,jsonb) RENAME TO run_absorb_private;--> statement-breakpoint
CREATE FUNCTION run_absorb_into(p_run uuid,p jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r agent_runs;
BEGIN
  IF p ? 'sharingSource' THEN
    SELECT * INTO r FROM agent_runs WHERE id=p_run FOR UPDATE;
    IF r.id IS NOT NULL AND r.personal_audience IS NOT NULL AND r.trigger='mention'
       AND EXISTS (SELECT 1 FROM agents a JOIN channels c ON c.org_id=a.org_id AND c.id=r.channel_id
         WHERE a.id=r.agent_id AND a.org_id=r.org_id AND a.scope='personal' AND NOT a.external
           AND c.kind='channel' AND a.owner_user_id=p->'audience'->>0) THEN
      INSERT INTO sharing_sources (org_id,agent_id,run_id,readers,sources,revision)
        VALUES (r.org_id,r.agent_id,r.id,CASE WHEN r.personal_reached OR r.absorbed_origins IS NOT NULL THEN ARRAY[p->'audience'->>0] ELSE r.personal_audience END,jsonb_build_array(p->'sharingSource'),
          coalesce((SELECT revision FROM sharing_policies WHERE org_id=r.org_id AND agent_id=r.agent_id),0))
        ON CONFLICT (run_id) DO UPDATE SET sources=CASE
          WHEN sharing_sources.sources @> excluded.sources THEN sharing_sources.sources
          ELSE sharing_sources.sources || excluded.sources END;
    END IF;
  END IF;
  PERFORM run_absorb_private(p_run,p);
  IF NOT (p ? 'sharingSource') AND (p ? 'origins' OR coalesce((p->>'reached')::boolean,false)) THEN
    UPDATE sharing_sources SET readers=ARRAY[]::text[] WHERE run_id=p_run;
  ELSIF NOT (p ? 'sharingSource') AND p ? 'audience' AND jsonb_typeof(p->'audience')='array' THEN
    UPDATE sharing_sources SET readers=personal_audience_both(readers,ARRAY(SELECT jsonb_array_elements_text(p->'audience')))
      WHERE run_id=p_run;
  END IF;
END $$;
