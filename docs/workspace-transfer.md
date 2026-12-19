# Moving a workspace from another server

`main.ts transfer-workspace` moves one workspace of another agentes.chat server into a workspace of this one. Its people, agents, channels, DMs, threads and messages move with their dates, along with the wiki, the Drive and its files, tasks, routines, memory and skills.

Settings › Import carries only agents, skills, public channels, routines and shared memory. A backup restores a whole server and replaces its database. Neither one merges one workspace into another, and this command does.

## What it does

- **Ids stay as they are.** UUIDs don't collide across servers. The exceptions are the workspace's own id, people who already have an account here, and rows that already exist here under a unique key: #general, a DM between the same people, the right hand, the everyone role, and an agent named with `--merge-agent`. Those merge into the existing row, and every reference to them is rewritten, whether it sits in a column, in text or in JSON.
- **People are matched by email, ignoring case** (`--map-user old=new` covers an email that changed). Anyone not found is created without a password, so they need a link from `main.ts password-link <email>`.
- **Tasks get new numbers after this workspace's last task**, in their old order. The report lists each old and new number.
- **Taken names get a suffix.** A skill or wiki page whose slug is taken here, and a browser profile whose name is, gets `-<suffix>`.
- **Secrets are not copied.** Connections, AI accounts, Vault items, mail, databases, buckets, webhooks and computers are encrypted with the other server's key. The report lists them under `resign`, without any secret, so each can be signed in again here.
- **Short-lived rows are not copied.** That covers sessions, invitations, public links and queued sends.
- **References to anything not copied follow their foreign key.** A row that pointed to something left behind is handled as if that thing had been deleted here: cascade removes the row, and otherwise the reference is cleared. Every foreign key is checked before the commit, and the counts must add up for every table (`source = copied + merged`, `after = before + copied - cascaded`).
- **It runs in one transaction.** Without `--commit` the transaction is rolled back, which gives a dry run with the same report. Files are copied after the commit.

## Steps

1. **Stop the old server** so its routines and agents don't run twice. Then dump its database: `pg_dump -Fc -d <old database> -f old.dump`.
2. **Restore the dump into a scratch database** on this server's Postgres: `createdb old_copy && pg_restore -d old_copy --no-owner old.dump`.
3. **Migrate the copy to this server's version**: `DATABASE_URL=<old_copy address> bun apps/server/src/main.ts migrate`. The command refuses a copy whose tables lack columns this version has.
4. **Do a dry run:**

   ```sh
   SOURCE_DATABASE_URL=<old_copy address> bun apps/server/src/main.ts transfer-workspace \
     --source-org <old workspace id> --target-org <workspace id here> \
     --merge-agent <old handle>=<handle here> \
     --replace-text https://old.example.com/=https://new.example.com/ \
     --rename-suffix old --source-files <old FILES_DIR | db | s3> > dry-run.json
   ```

   Read `tables`, `people`, `merges`, `renamed`, `issueNumbers` and `resign` in the report. Every problem stops the run.
5. **Run it again with `--commit`.** Its session uses `session_replication_role = replica`, so it needs a database role allowed to set that (the owner or a superuser).
6. **Afterwards:**
   - Sign in again to each connection listed under `resign`.
   - Send a `password-link` to each person who was `created`.
   - Check the routines that came over.
   - Drop the scratch database.

## Two workspaces of the same server

When both workspaces are on this server, the source is read from a copy of this database and `--same-server` is added. The source's ids are already here, so inside the same transaction the command first deletes the source workspace here, then copies it in from the copy under the same ids. The command refuses a source that is on this server unless the flag is given.

1. **Pause the source workspace** (its routines and agents) so nothing runs twice or writes after the dump.
2. **Dump this database and restore it as the copy**: `pg_dump -Fc -d <database> -f now.dump && createdb ws_copy && pg_restore -d ws_copy --no-owner now.dump`. The copy is already at this version, so it needs no `migrate`.
3. **Dry run, then `--commit`**, with `SOURCE_DATABASE_URL=<ws_copy address>`, `--same-server` and `--source-files <this FILES_DIR | db | s3>`. Files are copied from the source workspace's folder to the target's.
4. **Afterwards**, as above. Once the files are checked, remove the source workspace's files folder (`orgs/<source id>`), then drop `ws_copy` and delete the dump. Both hold a copy of every workspace.

`--source-files s3` reads the old bucket from `SOURCE_S3_ENDPOINT`, `SOURCE_S3_BUCKET`, `SOURCE_S3_ACCESS_KEY_ID`, `SOURCE_S3_SECRET_ACCESS_KEY`, `SOURCE_S3_REGION` and `SOURCE_S3_PATH_STYLE`. `db` reads the copy's own `blobs` table.
