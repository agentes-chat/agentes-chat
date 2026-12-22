# 0329. A workspace's own emoji

- Status: Proposed (server, web; the phone draws them, its picker is left for later)
- Date: 2026-12-22
- Relates to: ADR 0091 (GIFs and stickers: the picker's tabs, its settings page), ADR 0019 (file storage), ADR 0010
  (realtime)
- Code: schema `packages/db/src/schema/custom-emoji.ts` (`custom_emojis`); the shared rules
  `packages/ui/src/custom-emoji.ts` (`@agenteschat/ui/custom-emoji`: `CUSTOM_EMOJI_NAME`, `normalizeCustomEmojiName`,
  `customEmojiNameOf`, `splitShortcodes`, `CustomEmojiView`); engine `packages/engine/src/custom-emoji.ts`
  (`readEmojiImage`, `sniffEmojiImage`, `isAnimatedImage`, `createCustomEmoji`, `renameCustomEmoji`,
  `deleteCustomEmoji`, `importCustomEmojiZip`, `parseEmojiAliases`, `customReactionOf`, `customEmojiFile`,
  `CUSTOM_EMOJI_LIMITS`), reactions in `packages/engine/src/context/feedback.ts` (`personReaction`); routes
  `apps/server/src/routes/app/custom-emoji.ts`, the import's body limit in `apps/server/src/http/body-limit.ts`; client
  `api.customEmoji`, `useCustomEmoji` and its changes, `emoji.changed` in `packages/client/src/realtime/machines.ts`,
  words `packages/client/src/lib/custom-emoji.ts`; kit `CustomEmoji`, `EmojiPicker`'s `custom`, `Composer`'s
  `customEmoji`; web `components/Reactions.tsx` (`useCustomEmojiSection`, `ReactionGlyph`), `chat/Shortcode.tsx`,
  `lib/markdown.tsx` (`withShortcodes`), `components/CustomEmojiSettings.tsx`; phone
  `apps/mobile/src/features/chat/CustomEmoji.tsx`

## Context

Teams coming from Slack bring their own emoji: the team's logo, a parrot that dances, a `:shipit:`. Without them a
workspace here feels like someone else's, and their old messages and habits (`:lgtm:`) read as noise. Slack's export
gives each emoji as a picture named after it, and aliases as a list of names.

## Decision

### 1. One table, one picture per name, aliases point to a picture

- `custom_emojis` (tenant table, `org_id`): `name` unique in the workspace, 1 to 64 of `[a-z0-9_+-]` (Slack's rule);
  a picture (`blob_key`, `content_type`, `animated`, `size`, `width`, `height`) or an alias (`alias_of`, another emoji
  of the same workspace, by a foreign key on `(org_id, alias_of)` so it can never point into another workspace).
  Deleting a picture deletes its aliases (cascade). An alias of an alias is stored as an alias of the picture.
- The picture is in the platform's blob store under `orgs/{org_id}/custom-emoji/{sha256-16}.{ext}`, like the
  workspace's logo: no artifact row, no Drive entry, and it leaves with the workspace (`purgePrefixes`). Two names of
  the same bytes share the file; a file goes when no row names it.
- Limits: 256 KB and 512×512 a picture (128×128 is what the apps draw best), 5,000 names a workspace. These pictures
  don't count against the workspace's storage meter (ADR 0079), as its logo doesn't.

### 2. Pictures are read by their bytes

- PNG, GIF, JPEG or WebP, by their first bytes (`sniffEmojiImage`), never by a declared type or a file's extension; the
  size from the header (`imageSize`). Anything else is refused (`custom_emoji.type`), an SVG included: it could carry
  script, and these are drawn everywhere.
- PNG, JPEG and WebP lose their metadata (`stripImageMetadata`), frames kept. A GIF is kept as sent so it stays
  animated. `animated` is a GIF of two frames or more (its blocks walked, never decoded), a PNG with `acTL` (APNG) or a
  WebP whose extended header says animation.
- Served by `GET /api/app/organizations/{orgId}/custom-emoji/files/{file}` to the workspace's members only, only for a
  file one of its rows names, with `imageFile`'s headers (`nosniff`, `sandbox`, cached for good: the name is a hash).

### 3. Who does what

- Every member lists them (`GET …/custom-emoji`) and uses them. Adding (`POST`, a picture or `aliasOf`), renaming
  (`PATCH …/{id}`), deleting (`DELETE …/{id}`) and importing (`POST …/import`) are for who holds `configure` (the
  workspace's admins), as its logo and its GIFs are. Each change is audited (`custom_emoji.created`, `.renamed`,
  `.deleted`, `.imported` with counts) and broadcast as the id-free `emoji.changed`, on which the apps read the list
  again. 300 adds and 10 imports an hour per person.

### 4. A zip import, Slack style

- A zip (base64, up to 32 MB and 2,000 files, read with the engine's own zip reader, each entry inflated to its declared
  size): each picture's file name is its emoji's (`Party Parrot.gif` → `party-parrot`); folders, `__MACOSX/` and hidden
  files are ignored. An optional `_aliases.txt` holds one `alias → target` a line (also `->`, `=>`, `=`, a comma or a
  space; `#` starts a comment); a target may be a picture of the same zip.
- Each file on its own, never all or nothing: `created`, `skipped` (a name the workspace has, a name twice in the zip,
  a file that isn't a picture) or `error` (a name that can't be one, a picture that fails §2, a target that doesn't
  exist, a full workspace), each with its code. What was added stays when something else fails.

### 5. Reactions

- A reaction stays a text (`message_reactions.reaction`): one of the workspace's own is `:name:`. The server takes it
  only while the workspace has that name (`reaction.unknown_emoji` otherwise, so another workspace's never counts) and
  stores it under the picture's name, so an alias and its target are one reaction. Unicode reactions are unchanged.
- Agents still react with unicode only (`react`): their tool's input stays one emoji.
- Renamed or deleted, a reaction keeps the name it was given; the apps show it as its `:name:` text from then on.

### 6. Words

- `:name:` in a message's words shows the workspace's emoji of that name, at the height of the line, in the web and the
  phone. Never inside a code span or block (the renderers keep code apart before), never inside a word or a clock's time
  (`10:30:45`), and a name the workspace doesn't have stays as typed. The stored text is what was typed: the agents read
  `:name:`, and search finds it.

### 7. The apps

- The composer's picker and every reaction picker show the workspace's own first, in a section of their own with its
  tab, searched by name with the rest; recents remember them, and one deleted since drops out. A pick is `:name:`: the
  composer writes it at the caret, a reaction sends it. For who holds `configure` the picker ends with "Manage emoji",
  which opens Settings › Workspace › Custom emoji (beside GIFs and stickers): the grid with search, Add (a picture and a
  name taken from its file) and Import a zip with what became of each file, and Delete, which says its aliases go too.
- The phone draws reactions and words with the workspace's emoji (expo-image, with the session, still under reduced
  motion). Its picker sheet doesn't offer them yet, nor does it have the settings page: both are left for a later change.

## Consequences

- A workspace brings its Slack emoji in one zip, and old habits work in the composer and in reactions.
- An admin who deletes an emoji leaves `:name:` texts behind instead of broken pictures; there is no undo.
- Every app reads one more list when a workspace opens (kept until `emoji.changed`), and a picker lists up to 5,000
  emoji without virtualization; a workspace near that will want a lighter grid.
- Other languages than English and Portuguese get the new words through the usual translation work (ADR 0122).
