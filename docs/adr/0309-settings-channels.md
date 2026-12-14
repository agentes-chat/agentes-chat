# 0309. Settings › Channels: every channel in one place

- Status: Accepted
- Date: 2026-12-14
- Builds on ADR 0085, 0125, 0151, 0240, 0251, 0295, 0298 and 0308
- Code: engine `packages/engine/src/channel-overview.ts` (`channelOverview`); server `routes/app/channels.ts` (`GET …/channel-overview`); client `api/types.ts` (`ChannelOverviewRow`), `useChannelOverview`, `lib/channel-overview.ts`; web `components/channels/ChannelsSettings.tsx`, `pages/settings-sections.ts`, `components/sidebar-state.ts` (`askChannel`), `lib/channel-details.ts`, `components/Alerts.tsx`, `scripts/bundle-budget.ts`; phone `features/settings/ChannelsScreen.tsx`, `features/settings/logic.ts`

## Context

A workspace's channels are configured one by one, from each channel's page. With forum and alerts channels next to chat and voice ones, and private channels some administrators are not in, nobody can see how the workspace's channels are set up without opening each of them.

## Decision

### Who sees it

A settings section "Channels" ("Canales" in Spanish) for who holds `manage_channels` in a team's workspace. Members without it do not see the section, as with Roles (`manage_roles`) or Integrations (`manage_connectors`): the sidebar already lists the channels they can see. A personal workspace keeps its group conversations in its sidebar and has no section. On the web it is the first line under Advanced; on the phone, a row of Advanced.

### What it reads

`GET /api/app/organizations/{orgId}/channel-overview` (`channelOverview`) lists every channel of the workspace, archived ones too, never a direct conversation, a task's or a file's conversation, a routine's room or a deleted channel. Each row has the channel's name, topic, layout, voice flag, visibility, how many roles a private one is limited to, its sector, when it was made and archived, and whether the reader is in it.

What is inside a channel is shown only where the reader already reads it by the channel list's rules (`inside`): public, a member, limited to a role they hold, or an administrator, who reads every channel (ADR 0151). There the row adds how many people and agents are in it, the integration apps that read it (ADR 0251) and when its latest message was written. The last activity skips quiet notices, personal agents' internal cards (`visibleMessageSql`) and held messages (`heldMessageSql`). Elsewhere those fields are null: a holder of `manage_channels` who is not an administrator sees a private channel they are not in by its name and settings only, as the archived channels' list and `updateChannel` already let them. No row carries a message's words.

### What it changes

The read grants nothing. Each action is the route the channel's own page uses, with its own check:

- Name and topic, and who can join (public or private, asked first), through `PATCH …/channels/{channelId}` (`updateChannel`). #general keeps its name and stays public here.
- The layout (chat, forum, alerts) through the forum's settings (`setForumSettings`), which needs read access, so it is offered only where the reader reads the channel. A voice channel keeps its layout.
- Archiving (asked first) and restoring through `DELETE …/channels/{channelId}` and `…/unarchive`. #general is never archived.
- Opening the channel, its members (the details' add flow) and an alerts channel's rules (the board's "Alert rules", for who manages the channel) on the channel's page. The ask waits in the sidebar's state (`askChannel`, read through `lib/channel-details.ts`) until the page shows that channel, as the sidebar's own buttons ask.
- "New channel" opens the sidebar's usual dialog (`NEW_CHANNEL_EVENT`), with its layout choice.

The section ships in the Settings page's chunk, which only Settings loads; a chunk of its own made the bundler split shared modules further and grew the start more. The start JS budget goes from 806 to 807 KiB (`next` measured 805.9, this change 807.3).

The kit has no data table: each channel is a settings row whose line of facts holds the columns, with chips for its type, a private channel and an archived one, so the list fits a phone's width. Search covers the name, topic, sector and apps; filters are type, visibility and state (active by default, archived, or both).

### Phone

The phone's settings have the same section, read only with the actions the phone already has: opening the channel, its members and settings screen (name, topic and who can join there), archiving and restoring. Changing a layout and an alerts channel's rules stay on the web.

## Consequences

- Administrators see every channel's settings and activity in one list; channel managers who are not administrators see the private channels they are not in by name only.
- A new kind of channel content shown in the list must be gated by `inside`, and the read stays classified in the personal-surface inventory (ADR 0283) under `visibleMessageSql`.
