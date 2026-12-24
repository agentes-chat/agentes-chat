-- Search holds no routine's brief any more: every firing wrote the same instructions into it again. The copies already
-- there go, found by the runs the briefs started.
DELETE FROM "search_documents" d
USING "routine_runs" rr
JOIN "agent_runs" r ON r."id" = rr."agent_run_id"
WHERE d."kind" = 'message' AND d."source_id" = r."trigger_message_id";
