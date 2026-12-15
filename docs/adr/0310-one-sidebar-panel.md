# 0310. One sidebar panel

- Status: Accepted
- Date: 2026-12-14
- Amends: ADR 0260 §1 (the tool column) and its 2026-11-28 addendum §1 (the inbox heads the list); builds on ADR 0159 (Personalizar), ADR 0151 §5 (Outros canais) and ADR 0308 (Alertas)
- Code: engine `packages/engine/src/sidebar-items.ts` (`SIDEBAR_TOOLS_MODES`, `SIDEBAR_BLOCKS`, `sidebarBlocksOf`, `SidebarView.toolsMode`, `.blocks`; `agents` in `SIDEBAR_ITEMS`, `withMissingTools`); server `routes/app/management.ts` (`SidebarView`); client `api/types.ts` (`SidebarToolsMode`, `SidebarBlock`), `lib/sidebar-view.ts` (`toolsModeOf`, `blocksOf`, `moveBlock`), `lib/sidebar-items.ts`; web `components/Sidebar.tsx` (`toolsPart`, `teamBlocks`, `OtherChannels`, `toolbarKeys`), `components/SidebarSetup.tsx` (`blockName`, the dialog's tools mode and block order), `layout.css` (`.sidebar__org--bar`, `.sidebar__tiles`), `desktop.css`

## Context

ADR 0260 §1 gave a team's sidebar two navigations side by side: a 64px column of icon tiles (Ir para, Início, the tools, More, Agora, the collapse) and the list beside it (the inbox, Favoritos, Canais, Alertas, Mensagens diretas). People read the tiles by their icons alone, the inbox sat apart from the other tools, and the column took 64px from the list at every width. EducUp's team asked for one panel, read top to bottom, and for each person to arrange it their own way.

## Decision

1. **One panel.** Open, a team's sidebar (web and the desktop app) is one scrolling list: the workspace's menu on top with Agora and the collapse beside it, the search (Ir para, ⌘K), then its blocks. By default the tools come first, as rows with their icon and name like the conversations' rows (Início, the tools in sight, the app store, More), then Favoritos, Canais with the person's own sections, Alertas, Mensagens diretas (after "Seus agentes" and, for who lists them apart, the agents) and Outros canais. Settings is the gear at the start of Send feedback's line, as in a personal workspace. Every block with a header opens and closes as before.
2. **The inbox and Agentes are tools.** The inbox is no longer a row apart: it is the first of the tools by default, in sight, and Personalizar places it like the others (In More included). Agentes (the agents' directory) is a regular tool, right after the inbox by default, `always` in both modes. A tool a saved order lacks goes back in its default place, right after the tool it follows by default, not at the end (`withMissingTools`).
3. **Each person's way, per workspace.** Kept in the person's sidebar view (`view.toolsMode`, `view.blocks`), on every device:
   - `toolsMode`: `list` (the default, a row each), `compact` (a row of the column's 40px tiles that wraps, names in their tips, a horizontal toolbar moved with ← and →, Home and End) or `section` (a "Tools" block that opens and closes like Favoritos; closed, it keeps the open tool's row in sight and counts what waits on the person in all the tools).
   - `blocks`: the order of the six blocks (`tools`, `favorites`, `channels`, `alerts`, `dms`, `others`). `null` is the default order. A stored order keeps the known blocks once and puts a missing one right after the block it follows by default, so a block added later shows where a person who never moved anything sees it.
   - Personalizar shows how the tools show (a three-way choice with a line on each), then the block order with up and down arrows and "Restaurar ordem padrão", then the tools' places and order as before (ADR 0159). A view saved before this reads as `list` and the default order.
4. **Collapsed, an icon strip.** Collapsing leaves the 64px column of ADR 0260 §1 and its 2026-11-28 addendum §6, and only then: Ir para, Início, the tools in sight, the app store, More, the conversations' faces and initials with their counts and dots, Agora (with how many work), Settings and the expand at its foot, a vertical toolbar moved with ↑ and ↓. The toggle keeps the focus as it moves between the panel's top and the strip's foot. A tablet at rest shows the strip and its toggle opens the panel over the page; a phone's drawer holds the panel.
5. **The rest of ADR 0260 stays**: Favoritos, personal sections, dragging and Alt+Shift+↑/↓, the unread marks (bold, the red count for mentions and DMs), the Alertas block's quiet dot and closed default (ADR 0308), Outros canais' one row and menu, with its filter that hides them and the row that shows them again (ADR 0151 §5 and its 2026-12-14 addendum), now a block of its own.
6. **A personal workspace** (ADR 0159) was already one panel: it keeps its order of parts and its More at the end, and its tools take the same three ways to show. Collapsed, it keeps its rail.
7. **The phone** has its own home (Conversas, ADR 0260 §8) and shares no component with the web sidebar: unchanged. It reads the same view; the two new fields are optional and it ignores them.

## Consequences

- A team's sidebar loses the column's 64px while open; its default width (320px) now all goes to the list.
- The inbox can leave a team's sight if the person puts it in More; its count still shows on the tab title and, at phone width, on the menu button.
- The desktop app's sky over the sidebar no longer reaches 64px left of the list (`desktop.css`).
- New strings in English, Portuguese and Spanish (the shipped languages); the others fall back to English.

## Addendum (2026-12-15): Início and the app store are tools, Settings on top

Início and the app store were rows apart: Início first and the app store right above More in a team's panel and strip, the app store under the tools in sight and Início heading More in a personal workspace. Personalizar could not place them, as Agentes before §2. And Settings, at the start of Send feedback's line, stood alone at the panel's foot over the conversations where the server takes no feedback.

1. **Início and the app store are tools** (`home` and `appStore` in `SIDEBAR_ITEMS`): Personalizar offers each Sempre or Em Mais (no count, so no "Quando tiver algo"), moves them with the arrows, dragging and Alt+Shift+↑/↓, and Restaurar o padrão puts them back. By default nothing moves: in a team's panel both are in sight, Início first and the app store last of the tools (right above More); in a personal workspace Início is the first line of More and the app store in sight, last. A saved order without them gets them in that place (`withMissingTools`): Início first, the app store after the task manager.
2. **The app store opens over the page** from wherever it shows (a row, a tile, a line in More): it has no page of its own (`ToolLink` draws it as `AppStoreLink`). Início keeps its page.
3. **What is still not a tool**, fixed in its place: the search (Ir para, ⌘K: it opens the palette, which finds every tool and conversation), More itself (where the tools not in sight are, with Personalizar, so it can't leave sight), Agora, Settings and the collapse (the panel's own controls), and in a personal workspace's More, Go to.
4. **Settings is on top**, between Agora and the collapse, drawn as they are (a small ghost icon button, its name in its tip and label), in a team's panel and a personal workspace's alike, collapsed too in a personal workspace's rail. A team's strip keeps its tile at its foot with Agora and the expand. Send feedback keeps its own row, and the panel's foot holds nothing more.

Code: engine and client `sidebar-items.ts` (`home`, `appStore`, their defaults and places in both orders); web `SidebarSetup.tsx` (`SIDEBAR_TOOLS`, `ToolLink`), `Sidebar.tsx` (`MoreTools`, `SettingsEntry` `head`), `arrival/FeedbackDialog.tsx` (`FeedbackMark`), `layout.css` (`.sidebar__head-settings`).
