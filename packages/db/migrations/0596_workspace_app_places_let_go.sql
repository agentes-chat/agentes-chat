-- A place taken from a Workspace app in the moment something in it changes (ADR 0409 §6). What changed is noted for a place
-- that is there, and held, until it is written: noted for one that was just gone, the key refused it, and with it the
-- message, the file or the page that a person was changing.
CREATE OR REPLACE FUNCTION "workspace_app_touch"(org uuid, place uuid, what text, item uuid) RETURNS void
LANGUAGE sql BEGIN ATOMIC
  INSERT INTO "workspace_app_touched" ("org_id", "place_id", "kind", "item_id")
    SELECT org, p."id", what, item FROM "workspace_app_bound_places" p WHERE p."id" = place FOR KEY SHARE
    ON CONFLICT ("place_id", "kind", "item_id") DO UPDATE SET "xact" = excluded."xact", "at" = excluded."at";
END;
