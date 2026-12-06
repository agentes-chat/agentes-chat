-- Open jobs by their key's start, for `routineJobAlive` (a byte range of this index). Built concurrently, outside any
-- transaction (`migrateInSteps`): a plain build would hold every job queued meanwhile. IF NOT EXISTS: a database where
-- the same index was already built by hand keeps it. An earlier name of it, left invalid by a failed concurrent build,
-- goes.
-- deploy-safe: no version of the server ever made or read this index.
DROP INDEX CONCURRENTLY IF EXISTS "outbox_open_dedupe_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "outbox_open_dedupe2_idx" ON "outbox" USING btree ("dedupe_key" text_pattern_ops) WHERE "outbox"."status" in ('pending', 'processing');
