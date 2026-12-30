import type { AgentPagePart } from "./agent-page";
import map from "./settings-map.json";

/**
 * One place in the settings: a screen, a card on it or a control in that card, as i18n keys. Made from the web app's
 * source by `bun run settings:map` (scripts/settings-map.ts); a web test keeps it current.
 */
export interface SettingsMapEntry {
  /** A settings section's id, or `agent:<tab>` for a tab of an agent's page. */
  screen: string;
  /** Label keys from Settings (or an agent's page) down to the screen, in a team workspace on agentes.chat Cloud. */
  path: string[];
  /** The same where it differs (`settingsPath`): a team's own server, a personal workspace, and one with other people. */
  selfhostPath?: string[];
  personalPath?: string[];
  sharedPath?: string[];
  /** The page's own tab (and view) it is on, when not the one the page opens on. */
  tab?: string[];
  /** One item's own page or window, opened from the screen's list, that it is in. */
  inside?: "device" | "computer" | "phone" | "browser" | "account" | "mailbox" | "database" | "app" | "role";
  /** The card or dialog it sits in. */
  card?: string;
  /** The control's own title; none for a card's own entry. */
  title?: string;
  /** What it does: the row's (or card's) help line. */
  hint?: string;
  /** The words of its controls: a picker's choices, a button's label. */
  choices?: string[];
  /** The permissions it needs, when not everyone's. */
  may?: string[];
  /** Only on this edition. */
  edition?: "cloud" | "selfhost";
  /** The `offer_open_page` page that opens the screen. */
  page?: string;
  /** On an agent's page: the parts it stands behind (`AGENT_PAGE`), one list for each way to it. */
  when?: AgentPagePart[][];
  /**
   * What it waits for besides, as every way to it does: a choice made beside it (`chosen`), something to list
   * (`filled`), or an app, a mailbox or a database the agent uses, whose own row it is in (`app`). In Settings: a
   * server that gives agents email (`agentMail`), an app to link (`links`), or who set up the server (`operator`).
   */
  note?: "chosen" | "filled" | "app" | "agentMail" | "links" | "operator";
  /** The phone app has nothing by this name. */
  webOnly?: true;
  /** Where the phone app keeps a Settings page: under You, or as a line of its own instead of a tab. */
  phone?: "you" | "line";
}

export const SETTINGS_MAP = map as SettingsMapEntry[];

/** Whose Settings: the list has its own words and order for each. */
export interface SettingsView {
  cloud: boolean;
  /** A personal workspace (ADR 0159), and whether other people are in it. */
  personal: boolean;
  others: boolean;
}

/** `e`'s path as that list shows it. */
export const settingsPath = (e: SettingsMapEntry, { cloud, personal, others }: SettingsView): string[] =>
  (personal ? (others && e.sharedPath) || e.personalPath : !cloud && e.selfhostPath) || e.path;

/** Whether an entry stands in Settings: the others are an agent's page and screens of their own. */
export const inSettings = (e: SettingsMapEntry) =>
  !e.screen.startsWith("agent:") && !["right_hand", "channel", "task_manager", "message"].includes(e.screen);

/** Every page of Settings by its own name, what is under Advanced last, as its list has them. */
export const SETTINGS_PAGES: readonly SettingsMapEntry[] = SETTINGS_MAP.filter(
  (e) => inSettings(e) && !e.card && !e.title,
).sort((a, b) => Number(a.path[0] === "settings.advanced") - Number(b.path[0] === "settings.advanced"));
