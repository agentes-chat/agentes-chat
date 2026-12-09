ALTER TABLE "agents" ADD COLUMN "ceded_handles" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
WITH ceded AS (
  SELECT org_id, target_id, array_agg(DISTINCT details->>'from') AS handles
  FROM audit_log
  WHERE action = 'agent.handle_ceded' AND target_type = 'agent'
    AND details->>'from' ~ '^[a-z0-9_-]{1,32}$'
  GROUP BY org_id, target_id
)
UPDATE agents AS a
SET ceded_handles = ceded.handles,
    previous_handles = ARRAY(SELECT h FROM unnest(a.previous_handles) AS h WHERE h <> ALL(ceded.handles))
FROM ceded
WHERE a.scope = 'personal' AND a.org_id = ceded.org_id AND a.id::text = ceded.target_id;
