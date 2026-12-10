-- No transaction holds this migration (`migrateInSteps`): Postgres refuses CONCURRENTLY inside one, and search_documents
-- (one row per message) is written all the time. A statement that fails leaves the migration unrecorded, and the next
-- start runs it again: hence the DROP before the build, which leaves an invalid index under its name when it fails.
-- One pass over the table to build it; rows are neither rewritten nor locked against writes.
-- deploy-safe: only this migration builds the index, so the drop removes what a cut-short run of it left and nothing a running version has
DROP INDEX CONCURRENTLY IF EXISTS "search_documents_fold_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "search_documents_fold_idx" ON "search_documents" USING gin (to_tsvector('simple', search_fold(coalesce(title, '') || ' ' || coalesce(body, ''))));
