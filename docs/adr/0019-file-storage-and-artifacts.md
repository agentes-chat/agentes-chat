# 0019. File storage per organization, and artifacts

- Status: Accepted. Amended 2026-10-30 by ADR 0088 (deleted workspaces go at the end of their 7 days; a deleted account's photos). Amended 2026-11-01 (a page has no network). Amended 2026-11-14 (connecting a bucket service by service). Amended 2026-12-26 (a page is drawn in the sealed frame of ADR 0410). Amended 2026-12-27 (everything a workspace keeps moves when it changes its storage)
- Date: 2026-10-14

## Decision

**Blob stores.** Files go through a `BlobStore` (put, get, delete, list, signed GET URL). Implementations: S3-compatible buckets (a small SigV4 client over `fetch`, no SDK, so tests swap the transport for an in-process fake server), Postgres (fallback when the deployment has no bucket; can't sign, so downloads are streamed), and memory (tests). Platform storage is our bucket from `S3_*` (Cloudflare R2), one key prefix per org (`orgs/{orgId}/`); without `S3_*` it is Postgres. Objects are private.

**Deleted workspaces.** A workspace deleted with its last member's account leaves platform storage through the job `org.files.purge`, enqueued with the deletion and without `org_id` (the row would go with the workspace): its keys under `orgs/{orgId}/` and its logo under `org-logos/{orgId}/`. On disk (`FILES_DIR`) each folder goes at once with the folders inside it (`deletePrefix`). Elsewhere a run deletes 1,000 keys of each, and the job runs again while a page comes back full. It keeps trying through a storage outage for about 30 days (240 attempts). A second pass a day after the deletion takes files that work under way stored after the first. It never touches a workspace that still exists. A bucket the workspace brought stays its own.

*Amended 2026-10-30 (ADR 0088):* every workspace is deleted at the end of its 7 days by the `org.delete` job, whoever asked (an owner, or the account of its only member), and that job queues `org.files.purge` and its second pass in the transaction that deletes the row. A deleted account's photos (`avatars/{userId}/`) leave platform storage through `user.files.purge`, queued in the account's deletion with no `org_id`: one page of 1,000 keys holds them all, since a new photo replaces the last, it keeps trying as long as `org.files.purge` (240 attempts), and it never touches an account that still exists. The route also deletes them at once, best effort.

**Per-org storage.** An org may bring its own S3-compatible bucket (R2, AWS S3, MinIO, Wasabi…): `storage_configs` keeps endpoint, region, bucket, prefix, path-style, the access key id, and the secret envelope-encrypted like provider keys (bound to org and row); only hints come back. Rows are immutable after the probe: new settings are a new row. Every blob read and write goes through `BlobStoreResolver.forOrg(orgId)` (where new objects go) and `forConfig(orgId, configId)` (where an existing object was written). Each artifact version records `storage_config_id` and its key, so switching storage never breaks old files; an admin-started job (`storage.migrate`) copies existing objects to the current storage and repoints them, saving progress after each object and resuming after a failure. Google Drive and OneDrive as storage are not planned: those services connect through Conectores (ADR 0107), and `storage_kind` keeps their values unused.

**Verify before activating.** `POST …/storage/test` writes, reads, lists and deletes a probe object and reports each step with a clear reason (key refused, bucket missing, wrong region, no permission, unreachable). `PUT …/storage` switches on only settings whose fingerprint (settings + keys) passed a test in the last 30 minutes. Only admins (`configure`) manage storage; tests, switches and migrations are written to `audit_log`.

**SSRF.** An endpoint typed by a person must be https, without credentials, not a `localhost`/`.local`/`.internal` name, and neither the host nor any address it resolves to may be private, loopback, link-local (cloud metadata), CGNAT, multicast or reserved. The same guard (`assertPublicHttpsUrl`) is for custom MCP URLs. DNS can change between the check and the request (rebinding); the guard still stops typed-in internal targets, and the S3 client never follows redirects.

**Artifacts.** `artifacts` (kind, title, channel and thread of origin, current version, creator and last editor, `untrusted`) and `artifact_versions` (storage, key, size, SHA-256, note, author, run). Kinds: `document` (Markdown), `table` (columns + rows, CSV export), `diff` (files with unified patches, `.patch` export), `html` (a self-contained page), `diagram` (Mermaid). Sizes and shapes are validated. Visibility comes from the channel: org-wide when there is none; people see channels they belong to and public ones; agents see their run's channel, public channels they are in, and org-wide files. A file you can't see is "not found". People create in the Drive or in their channels and save new versions of documents and tables (a stale `baseVersion` is 409); the creator or an admin deletes. Agents use `create_artifact`, `update_artifact` (`drive:write`), `read_artifact`, `list_artifacts` (`drive:read`) through the Tool Gateway; the reply carries `meta.artifacts`, and the channel gets `artifact.created` / `artifact.updated`. Artifacts are indexed for search (kind `file`) through the outbox with the channel's visibility. Downloads are short-lived signed URLs (5 minutes) after the visibility check, or our streaming endpoint, always as attachments.

**HTML is untrusted.** A page an agent (or a person) writes can contain anything. It is stored as is and flagged `untrusted`. The app renders it only in a sandboxed iframe served from a separate origin, never inline on the app's origin; our own endpoint serves it as an attachment with `Content-Security-Policy: sandbox` and `nosniff`. Agents reading it get it labeled as data, never instructions.

*Amended 2026-11-01:* "Separate origin" means the opaque origin of a sandboxed blob frame. The sandbox alone left a page free to send what it held to any address, and the card on a message runs it as soon as it shows, with no click and no approval: an agent led astray by something it read had a way out. So a page now starts with a fixed prefix holding its policy (`isolatedPage`, `packages/client/src/lib/isolated-page.ts`): no network, no outside script, image or font. It is a fixed prefix because inserting after the first `<head>` lands inside `<!-- <head> -->`. The app's own pages carry `frame-src` so a frame can't navigate itself away, which no policy inside it can stop. The sandbox gains `allow-forms`: a browser fires no `submit` without it, and `form-action 'none'` still keeps a form from leaving.

*Amended 2026-11-03 (which files keep versions):* Versions are for what is worked on over time: documents, tables, diffs, pages, diagrams, and uploaded files such as a PDF, a spreadsheet, a zip or code. A picture, a clip or a recording (`image/*`, `video/*`, `audio/*`) is a snapshot: an agent's screenshot of a page, a photo someone posted. A new one is a new file, never a version of the old, so the viewer shows neither the history nor "Enviar nova versão" for it, and `addFileVersion` refuses it (`artifact.not_versioned`) for people and agents alike: `upload_file` with `artifact_id` answers the agent before any bytes move, so it shares the picture again as a new file. The rule is by type, not by where the file was posted, because a PDF dropped in a chat is as much a living document as one uploaded in the Drive. A snapshot that already has versions from before keeps them and their history. The server says it once (`keepsVersions` in `packages/engine/src/artifacts.ts`, `versioned` on the artifact's detail) and the apps follow it.

*Amended 2026-12-26:* the frame is no longer a blob of the app's own. On the web a page is drawn in the empty document the server answers at `GET /api/page-frame`, sealed by its own answer (ADR 0410 §1), as an app's page and a live block are: one component, `apps/web/src/components/PageFrame.tsx`, whose frame says it is there and is then handed the page, behind the same fixed prefix. It is on every server, with Workspace apps or without, and on the content origin of public links (ADR 0302), where a shared Word document is drawn in a frame with no scripts inside it. Where that document doesn't come, the person is told and tries again. A link in a page that names no scheme does nothing, as before, and a page that loads itself again is drawn anew by the app around it, for the frame's seal lets it ask for nothing, itself included. The fixed prefix also takes away the means of a call between browsers, on the web and the phone, whose web view is still written the page itself. What a page can do is unchanged but in one thing: in Chrome it takes the keyboard only after a press in it (ADR 0410 §3), so one that puts itself in focus as it opens, a game, waits for that press. Tried in Chrome by `bun run check:app-page`, with the same page that tries an app's frame.

## Consequences

- One code path for every store; the org's bucket is just another config row.
- Old files keep working after a switch without a migration; the migration is optional and safe to re-run.
- The Postgres fallback keeps development free of external services, but is meant for small files only.
- Self-host can also keep files on local disk (`FILES_DIR`).

## Addendum (2026-11-11): the address is checked again as every request connects

The check when an address is saved doesn't hold for later requests: a name can answer with another address afterwards, and a workspace's own bucket with virtual-hosted addressing is reached at `bucket.endpoint`, a name the saved check never saw. So every request to an address a workspace's people, agents or connected servers named goes through one fetch, `outboundFetch` (`net-guard.ts`), which is `publicHttpsFetch` (ADR 0146): the host is resolved and checked at that request, the socket goes to the checked address, and a redirect isn't followed. It covers the workspace's own bucket, a custom MCP server's sessions (a 307 or 308 that stays on the same origin is followed, each hop checked again), MCP OAuth's discovery, registration, token exchange and refresh, the icon a server lists, and `web_fetch` (its own redirects, each hop checked). The saved check stays, for its plain errors.

Addresses the operator sets by env (the platform bucket, a search or speech server) are trusted and never checked. Where the operator lets workspaces reach the server's network (`allowsPrivateEndpoints`, ADR 0146: self-hosted and closed to sign-up, or `MODEL_ENDPOINTS_PRIVATE`), `outboundFetch` is the plain `fetch`, as before, so a proxy set for the server keeps working (`allowPrivateOutbound` at boot; removed by ADR 0210's 2026-12-18 addendum: `outboundFetch` is always pinned).

## Addendum (2026-11-14): connecting a bucket service by service

Seven technical fields at once kept "your own bucket" for people who already knew S3. Settings › Storage now offers "Connect storage" once the option is picked, and its dialog asks first where the bucket is: Cloudflare R2, Amazon S3, Backblaze B2 or Other. Each service gets its own steps, each saying where to click in that service's dashboard (its menu names in the English the dashboards show by default) and taking only what that step gives: R2 asks for the bucket, the two keys and its endpoint; Amazon S3 for the bucket, its region from a list and the keys, with a button that copies an IAM policy reaching that bucket alone; Backblaze B2 for the bucket, its endpoint and the keys; Other keeps the seven fields. The app fills in the rest (`toS3Input` in `packages/client/src/lib/storage.ts`): R2 by its endpoint's origin, region `auto`, path-style; Amazon S3's endpoint from its region, virtual-hosted; B2's region read from its endpoint, path-style. The server still gets the same settings, tests them the same way and switches on only what passed.

The service picked is kept with the settings (`provider` in the row's options: `r2`, `s3`, `b2` or `other`, null for rows saved before) and returned by `GET …/storage`, so the option in use says "Cloudflare R2 · bucket" and "Edit connection" opens that service's steps. It stays out of the fingerprint: the same bucket under another name is still the bucket that passed. A test step that fails says its reason by its code in the person's language (the first step's refusals of an address or a bucket name carry their code too), and a refused permission adds what to check in that service.

## Addendum (2026-12-02): filing a file never posts it, and a message's file cards are capped

An agent asked to archive its old files moved a hundred of them one by one with `update_artifact`, and each move added the file as a card on its reply: one message with a hundred video tiles, whose first frames the browser fetched on open. Now:

- **Moving is filing.** `update_artifact` with only `folder` or `shared_drive` returns no `data.artifact`, so a move never adds a card. A new `move_files` tool (`drive:write`) moves many Drive files to one folder in one call (`moveArtifacts` already takes many ids) and posts nothing. Both descriptions say that filing or moving never posts files.
- **`upload_file` can file quietly.** With `folder` or `shared_drive` it saves to the Drive without attaching the file to the reply, unless `post: true`. Without them it still posts, as before.
- **A reply carries at most 10 files** (`REPLY_FILES_MAX` in `run-tools.ts`). Files past that stay in the Drive, and the call that saved them gets a line in its result saying how many are not attached, so the agent says where they are instead.
- **A message shows at most 6 file tiles** (`MESSAGE_FILES_SHOWN` in `@agenteschat/client`), then "+ N files", which shows the rest in place, on the web and the phone. A person's own batch of attachments and older replies stay readable, and only the shown tiles load their details.
- **A chat video tile loads nothing until it comes near the screen.** `VideoPlayer`'s tile sets its `src` (and the `#t` first-frame fetch) only once `useNearScreen` (`@agenteschat/ui`, the observer PDF covers and Drive previews already used) sees it within 600 px of the viewport; until then it is the same black box with its play button. The viewer loads at once.

## Addendum (2026-12-02): a message's files fold, and "+ N" opens the viewer

The fold above showed the rest in place, which brought every folded tile back at once. Now:

- **Up to 6 files show; past 6, the first 5 and a "+ N files" tile** (`filesShown` and `MESSAGE_FILES_SHOWN = 5` in `@agenteschat/client`), so a "+ 1" never takes the place a sixth tile would. The tile has the others' size and opens the viewer on the first folded file, with the message's files as its set to page through. Folded files make no request, not even their details. On the web the viewer preloads details only for the 3 files either side of the one shown, and bytes only for a neighbouring picture, never a video.
- **The phone folds sooner when the names say videos.** Videos run the message's full width there, two to a screen, so past 3 videos (by name, before any details load) a message shows 2 files and a full-width "+ N files" button that opens the viewer the same way. The phone's viewer pages through pictures and videos only, so when the folded files hold anything else (by name), the button shows them in place instead. Only shown videos mount, so only they read their first frame (`useStill`). The chat list draws rows at most a screen past what shows, so a row's stills are read only when it is near the screen.

## Addendum (2026-12-21): App files, and a write that streams

Proposed with ADR 0415. Built so far: 1 to 4 (`packages/engine/src/workspace-apps/app-files/`), over the store's uploads in
parts (ADR 0328). A Workspace app (ADR 0401) keeps files of its own, its App files. They are a
second kind of file in the store beside artifacts, and they are larger than a `put` should hold in memory.

1. **A store apart from the Drive.** App files are not artifacts: no row in `artifacts`, no versions and no
   visibility from a channel. Each is named by a path its app chooses, a write to an existing path replaces the file,
   and a person opens one only through the app. They go where the workspace's new objects go (`forOrg`), its own
   bucket included, and they move with the workspace when it changes its store.
2. **A write that streams.** `put` takes a file's bytes whole. App files need a write that takes a stream, on a
   folder and on a bucket (in parts), so a file of 256 MiB is never held in memory. Reads already stream where the
   store can (`stream`).
3. **PostgreSQL stays for small files.** On a server that keeps files in PostgreSQL, one of an app's files is at
   most 8 MiB, a starting value. The self-hosting guide says that files over 8 MiB need a folder or a bucket.
4. **What they count in.** App files count in the workspace's stored bytes and in its uploads a day (ADR 0079), and
   against neither on a workspace's own bucket, as its other files do.
5. **Deleting.** A file an app's code deletes is kept 7 days outside the storage count, as the Drive's trash is (ADR
   0111), and its owner or whoever holds `manage_apps` restores it. Deleting the app removes its files at once, kept
   deletes included.
6. **A post's files become artifacts.** Each file an app attaches to a post is copied at posting into an ordinary
   file of that channel, shown as made by the app, so it follows this ADR's rules from then on and stays when the
   app is deleted.
7. **Downloads.** An app's file is served as uploads are, always as an attachment. No address of it is given to
   anyone outside the workspace.

## Addendum (2026-12-25): folders and selections download as one zip

`GET /organizations/{orgId}/drive-zip?files=…&folders=…` sends Drive folders, with everything inside them, and files as one zip. A single file still downloads as itself.

- **Written as it is sent.** `zipStream` (`zip.ts`) reads one file at a time from its blob store and waits for the reader, so an archive of any size takes the memory of a few chunks and nothing is kept on the server. It is the writer for every archive that isn't small. Entries are deflated with their sizes after them; what is compressed already is copied at level 0. It is a zip64 past 65,535 files or 4 GiB.
- **Only what the person sees.** The files are chosen by the Drive list's own rule (`artifactScope`) and each is checked again when the archive reaches it. What they don't see, and a file whose stored bytes are gone or no longer read, is left out without a word, as the Drive's own cards do. Any other failure (a bucket that stops answering) breaks the download off: a cut download, never an archive that looks whole.
- **Names are the Drive's**, made safe on every system, at most 255 bytes, and unique (`zipPaths`). Live files go in as they download: Word, Excel, PowerPoint. Tables go in as CSV and diffs as patches.
- **Limits.** 5,000 files, 2 GiB before compression (the pictures of live files included), 200 ids in the address, folder paths of 640 bytes, 20 an hour per person. A longer path can't be extracted on every computer, and thousands of folders one inside the other would each hold the whole path in memory; picking a folder further in starts its path there. A browser saves a refused download as a file, so the apps ask with `check=1` first and say the refusal themselves.

## Addendum (2026-12-27): everything a workspace keeps moves when it changes its storage

The copy to another storage (`storage.migrate`) had grown a loop for each kind of file somebody remembered. Skills' files were in none: each was still read from where its row said, so nothing broke until the old bucket was closed, and then a skill lost its files. Nor did the copy look at what was on its way as it ran, such as an upload that began before the change and became a file in the old storage after the copy had ended.

**Two lists, and a table is on one of them.** Every table whose rows say where a file is (`storage_config_id`) is in `packages/engine/src/storage-kinds.ts`, and a test reads the schema and fails for one that is on neither list.

- **What is kept moves** (`KEPT_KINDS`): every version of the Drive's files (what is attached to messages, tasks and pages, and calls' recordings, are among them), live files' pictures, voice messages, an app's files, what its Versions are made of and its zips, skills' files, of every version and of skills in the trash, and what was deleted and can still be restored: the Drive's trash, for 30 days, and the files an app deleted (ADR 0415 §10), for 7.
- **What passes through is waited for** (`PASSING_KINDS`), never copied:
  - an upload in parts (ADR 0328): the store has its parts and whoever sends them has its links. It ends as a file of the Drive, which then moves, or is given up a day after its last part;
  - a call's recording on its way to the link the voice service was given, for a day at most after the call. Once it is there it is a file of the Drive;
  - a file a computer is about to fetch, which names a kept one again for some minutes.

**The trash goes last.** So an old bucket can be closed once the move is done, and nobody loses what they were still able to restore. It was first left where it was until it came back, which asked people to keep a bucket open for 30 days and told them so nowhere. It counts in the move's total, but takes no room on this server until it is restored, as before. A file that is thrown away or restored while it is copied is in the new storage all the same. What is past its days stays where it is, for it is about to be deleted there.

**What isn't moved.** Avatars, logos and icons are always on this server's storage and take no part.

**While it runs, every file is read from where its row says.** A row names the copy only once the copy is whole. An object several rows name, as a skill's versions do, is copied once and all of them follow together. New files go to the new storage from the moment it is chosen, and the copy goes through everything again until a pass finds nothing new. One that was cut goes on with what is left, so nothing needs to be written down about where it was. The copy of a file takes a name no object had, so none is written over one that somebody reads; only what an app's Versions are made of and its zips keep theirs, for one name there is always the same bytes. A file that is deleted while it is copied takes its copy with it.

**The old copy.** On this server's storage it is deleted an hour after its file moved (`storage.drop_old_copy`), later where a computer has yet to fetch it: a link that was given out, a page or a computer may have begun to read it there. Until then it is there twice, and counts once. An app's own files keep the rules of ADR 0403 §5 and ADR 0415. In a workspace's own bucket nothing is deleted: it is theirs.

**When it is done.** The move stays "running" while something of the second list stands in the old storage, and looks again each minute without spending an attempt; what is waited for counts in its total. Settings then says what that is, in one line under the progress: an upload, a call's recording or a computer (`waitsFor`), the one that may take the longest where there are several. "Done" says that nothing more is read from the old storage. Since a request may have asked where files go just before the change and write its file down after the end, each workspace's last move is looked at once more an hour later (`storage.look_again`), and taken up again if anything is there. That also takes along the skills' files and the trash that earlier moves left behind, so a move from before this change may run again once, by itself, and end as failed where the old bucket can't be opened any more. A move taken up again this way is in the audit log as the server's.

**What can't be read.** A skill's file, or one in a trash, whose object or whose whole bucket is gone stays named where it was and doesn't keep the rest from moving: nobody could read it before either. An app's Version whose files are lost is built again (ADR 0403 §9). For the files the Drive and an app still have, voice messages and live files' pictures the move still stops and says why, so that a bucket that can be opened again isn't given up by mistake.

**Room.** Back to this server's storage, everything that is to be copied has to fit in the workspace's limit (ADR 0079), skills' files and uploads under way included, or the move is refused before it starts. The later look asks the same, and leaves the files where they are if there is no room.
