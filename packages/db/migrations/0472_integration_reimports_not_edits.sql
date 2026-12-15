-- An integration's re-import of a forum post (`PUT /api/v1/channels/{id}/forum/posts/{externalId}`) set `edited_at` on
-- the root it mirrors, and an external agent's managed operations refuse a thread whose root was edited (ADR 0295).
-- Only that path ever set it on an integration's forum root, so clear it there: the body and meta stay as they are.
UPDATE "messages" SET "edited_at" = NULL
WHERE "edited_at" IS NOT NULL
  AND "author_type" = 'app'
  AND "origin" = 'integration'
  AND "thread_id" IS NULL
  AND "meta"->'forum' ? 'externalId';
