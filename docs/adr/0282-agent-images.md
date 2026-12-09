# 0282. An agent's own image, beside its drawn look

- Status: Proposed
- Date: 2026-12-08
- Extends: the agent's look (`agents.appearance`, `packages/tokens/src/look.ts`), the right hand's settings (ADR 0137), the workspace logo (`setOrgLogo`), import bundles
- Code: `packages/engine/src/agent-image.ts` (`agentImageBytes`, `setAgentImage`, `removeAgentImage`, `agentImageFile`, `agentImageData`), `setAgentAppearance` in `appearance.ts` (keeps the image), `exports.ts` and `imports.ts` (the image in a bundle), routes `PUT`/`DELETE …/agents/{agentId}/image` in `apps/server/src/routes/app/agents.ts` and `GET /api/app/agent-images/{orgId}/{agentId}/{file}` in `account.ts`; `isAgentImage` and `normalizeAppearance` in `packages/tokens/src/look.ts`; the kit's `Avatar` (`ac-avatar--image`), web `components/AgentImage.tsx`, phone `src/agent/AgentImage.tsx` and `features/agents/AgentImageRow.tsx`

## Context

An agent's face is drawn by the agent engine from a fixed allow-list: a color, eyes and an accessory. That keeps every agent in the product's pixel look, but a team can't make an agent look like what it stands for. A company that names its right hand after itself wants its logo on it; a team that gives an agent a mascot wants the mascot. People already have this choice (a photo or a pixel portrait, ADR 0166), and the workspace has a logo of its own.

## Decision

1. **An image, beside the drawn look, never instead of it.** An agent may have its own image. The apps show the image wherever its face shows; the drawn look (color, eyes, accessory) stays saved and edited as before, and is what draws wherever only a drawing can (point 6). Removing the image ("Use the drawing") goes back to it.

2. **Its address in the look, its bytes in the blob store.** The image's address is `appearance.image` (`/api/app/agent-images/{orgId}/{agentId}/{hash}.webp`), in the jsonb the look already lives in: every list, directory, payload and app that carries an agent's look carries its image with no other change, and no migration is needed. The bytes go to the platform's blob store (S3 or disk, as the server is configured), under `agent-images/{orgId}/{agentId}/`, as the workspace logo's do. A new image deletes the one it replaces; removing it deletes its file.

3. **Who.** Whoever may change the agent's look (`ownsOrManagesAgent`: its owner or who manages it), on its own calls: `PUT …/agents/{agentId}/image` (`{ imageBase64, contentType }`) and `DELETE …/agents/{agentId}/image`, each answering with the look. The workspace's right hand takes one like any agent: its look already had its own call outside `RIGHT_HAND_EDITABLE`, and so does its image. A change of the drawn look (`appearance` on `PATCH …/agents/{id}`) keeps the image and ignores one sent with it; `appearance: null` resets the drawn look and keeps the image too. Audited as `agent.appearance_changed` with the looks before and after. 20 changes of one agent an hour.

4. **What is kept.** JPEG, PNG or WebP up to 2 MB, checked by its bytes against the declared type (`readImage`, as a person's photo). The server then decodes it (refusing a picture of more than 40 million pixels before decoding) and draws it again as WebP at most 512 px on its longer side, never enlarged (`Bun.Image`, no new dependency). Only its pixels survive: EXIF, XMP, text chunks and comments are gone whatever the source carried, and the file is named by a hash of what is kept. 512 px is the largest face the apps draw (the 112 px hero) at three times the screen's density with room to spare, so one size serves every place; the apps scale it down. The apps crop it square before sending (the web's crop dialog, as PNG so a logo keeps its transparent background; the phone's system editor), and a non-square one is shown covering its square tile.

5. **Who sees it.** `GET /api/app/agent-images/{orgId}/{agentId}/{file}` serves it to the workspace's members, like its logo, cached for good (the name changes with the content). A look carries an image only when it is an address of that shape (or, in an import bundle, a picture: point 7); anything else in the field is dropped by `normalizeAppearance`, so the apps never load an address a client wrote. Where the image can't load (an invitation's page, read before its reader is a member), the drawn face shows instead.

6. **Where the drawing stays.** The image shows on every face the web, desktop and phone apps draw through their avatar (`Avatar` in the kit, the phone's `AgentAvatar`): messages, mentions, member and agent lists, the sidebar, notifications and the inbox, the agent's page and settings, the right hand's settings. It is always in its rounded tile, at every size, with its aura while it works and its presence badge. These keep the drawn look:
   - **Stickers** (ADR 0091) are the agent engine's own poses of the drawn agent (moods, gestures); an image has no pose to take, and a sticker drawn from it would only be the image again. An agent with an image keeps sending stickers of its drawn look, which is why that look stays chosen beside the image.
   - **Emails** draw agents from a fixed set of pre-drawn public pictures (`apps/web/public/email/`). An agent's image is the workspace's, served only to its members; putting it in an email would mean an address anyone holding the email can open, or a picture attached to every email. They keep the agent's color face.
   - **Scenes** that pose agents in the pixel sky (the onboarding, welcome and install scenes, the email crews), the iPhone's Live Activity and Apple Watch faces, and the desktop app's menu-bar list and per-agent app icons, which are drawn from the look on the device and read no session-bound file.

7. **Imports and exports.** An export (`GET …/export`) carries an agent's image in its look as a `data:` URL (`data:image/webp;base64,…`): an address of one server means nothing on another. An import sets it on the agent it makes or updates through the same path as an upload (checked, drawn again, stored); a picture of another kind is left out and listed in the item's `trimmed` (`appearance.image`), and a picture that fails to store leaves the agent with its drawn look. The bundle's whole size limit (32 MB) holds.

## Consequences

- Every surface that already drew an agent through the shared avatar shows its image with no change of its own; a new surface gets it by drawing agents through the avatar, as it should already.
- The look's jsonb gains one optional field. Old clients ignore it (they read only color, eyes and accessory) and keep drawing the agent.
- An agent with an image still needs a drawn look; one that never picked one gets the default (sky, round eyes, no accessory) beside its image.

## Open questions

- Whether emails should carry the image after all (attached, as the emails' art is on a server people outside can't reach), and whether the desktop app's menu bar and per-agent icons should fetch it with the computer's token.
