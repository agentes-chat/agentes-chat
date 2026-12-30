import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { SETTINGS_PAGES, type SettingsMapEntry, settingsPath } from "@agenteschat/i18n/settings-map";
import { withoutTrailingSlashes } from "./url-text";

/**
 * The app's places an engine text may send a person to: each with its address inside the workspace and the app's own
 * strings along the way, so an agent names a place as that person's app shows it, with a link that opens it. One in
 * Settings is read from the page's own list (`SETTINGS_PAGES`), so a page that moves or is renamed is named anew
 * everywhere. Texts are English: they take a place from here (`place`, `placeName`), never spell one by hand
 * (`test/places.test.ts`). No engine import here: constants all over the engine read it as they load.
 */
const SETTINGS = "settings.title";
const page = (section: string) => {
  const found = SETTINGS_PAGES.find((p) => p.screen === section);
  if (!found) throw new Error(`No page of Settings is ${section}`);
  return found;
};

interface PlaceAt {
  path: string;
  /** The app's strings along the way, as English texts and the link's default words name it. */
  names: readonly string[];
  /** The page of Settings it is, or what is `on` it: each workspace's own list says the way there. */
  section?: SettingsMapEntry;
  on?: readonly string[];
}

/** A page of Settings, or a tab or card on it (`on`), by the page's own list. */
const settings = (section: string, ...on: string[]): PlaceAt => {
  const at = page(section);
  return { path: `/settings/${section}`, names: [SETTINGS, ...at.path, ...on], section: at, on };
};

const PLACES = {
  /** A personal workspace's name for the page `workspace` is. */
  about_you: { ...settings("general"), names: [SETTINGS, ...(page("general").personalPath ?? [])] },
  workspace: settings("general"),
  ai: settings("usage"),
  billing: settings("billing"),
  connectors: settings("connectors"),
  /**
   * The app store, a dialog over any page (ADR 0016, addendum of 2026-12-13), by its row's name in the sidebar and the
   * phone's places: its link opens it over Settings › Apps.
   */
  app_store: { path: "/settings/connectors?apps=store", names: ["shell.appStore"] },
  connectors_address: settings("connectors", "connectors.otherConnect"),
  connectors_who: settings("connectors", "connectors.who"),
  github_repositories: settings("connectors", "githubApp.title"),
  /** What each agent may use of every app. */
  access: settings("access"),
  vault: settings("vault"),
  vault_connections: settings("vault", "vault.tab.connections"),
  notifications: settings("notifications"),
  /** The outside apps linked to the person's account (a chat app, a social network). */
  linked_accounts: settings("links"),
  invites: settings("invites"),
  devices: settings("devices"),
  /** Self-hosted only. */
  voice: settings("voice"),
  routines: { path: "/routines", names: ["shell.routines"] },
  /** Team's Departments view: where sectors are created, renamed, merged and deleted. */
  sectors: { path: "/team?view=sectors", names: ["team.title", "team.view.sectors"] },
  /** On the page of the agent the text is for (`{agentId}`). */
  agent_access: { path: "/agents/{agentId}?tab=access", names: ["agentPage.tabs.access"] },
  agent_usage: { path: "/agents/{agentId}?tab=usage", names: ["agentPage.tabs.usage"] },
} satisfies Record<string, PlaceAt>;

export type Place = keyof typeof PLACES;
/** Every place there is. */
export const PLACE_IDS = Object.keys(PLACES) as Place[];

const nameOf = (names: readonly string[], locale: AppLocale) => names.map((key) => serverText(locale, key)).join(" › ");

/**
 * A place's name as English texts write it ("Settings › Vault", "Configurações › Cofre"), with no link. The same on
 * every server: a text built as the engine loads holds it, and the person reads `shownName`.
 */
export const placeName = (id: Place, locale: AppLocale = "en") => nameOf(PLACES[id].names, locale);

/**
 * A place inside a tool's answer: the Tool Gateway puts it in the words of the person behind the run, with its full
 * address (`localizePlaces`). Where nothing does, it still reads as English.
 */
export const place = (id: Place) => `[${placeName(id)}](${PLACES[id].path})`;

let base = "";
let cloud = false;
/** This server's own address, at boot: what a place's link starts with. `agentesCloud`: whose settings list it shows. */
export function setPlacesUrl(publicUrl: string, agentesCloud = false) {
  base = withoutTrailingSlashes(publicUrl);
  cloud = agentesCloud;
}

interface PlaceFor {
  orgId: string;
  agentId: string;
  /** A personal workspace (ADR 0159), and whether other people are in it: its settings list has its own words and order. */
  personal?: boolean;
  others?: boolean;
}

/** A place's name as this server's app shows it to the person, in their workspace. */
const shownName = (id: Place, locale: AppLocale, { personal = false, others = false }: Partial<PlaceFor>) => {
  const { names, section, on = [] }: PlaceAt = PLACES[id];
  return nameOf(section ? [SETTINGS, ...settingsPath(section, { cloud, personal, others }), ...on] : names, locale);
};

const linked = (id: Place, locale: AppLocale, to: PlaceFor) =>
  `[${shownName(id, locale, to)}](${base}/org/${to.orgId}${PLACES[id].path.replace("{agentId}", to.agentId)})`;

/** `text` with each `place` in it as `locale` names it and a link that opens it; anything else is left as it is. */
export const localizePlaces = (text: string, locale: AppLocale, to: PlaceFor) =>
  PLACE_IDS.reduce(
    (out, id) => (out.includes(place(id)) ? out.split(place(id)).join(linked(id, locale, to)) : out),
    text,
  );

/** Whether `localizePlaces` has anything to change. */
export const namesPlace = (text: string) => text.includes("](/") && PLACE_IDS.some((id) => text.includes(place(id)));

/**
 * The places a prompt names, as the person's app shows them. The prompt itself stays English and the same for everyone
 * (its cached prefix), so this goes with what changes per turn. Null when it names none.
 */
export function placesNote(prompt: string, locale: AppLocale, to: PlaceFor): string | null {
  // Longest first, each taken out once found: a part of a page ("Settings › Vault › …") doesn't name the page too.
  let rest = prompt;
  const named = [...PLACE_IDS]
    .sort((a, b) => placeName(b).length - placeName(a).length)
    .filter((id) => {
      if (id === "vault") return /\b[Tt]he Vault\b/.test(prompt);
      if (PLACES[id].names[0] !== SETTINGS || !rest.includes(placeName(id))) return false;
      rest = rest.split(placeName(id)).join("");
      return true;
    });
  if (named.length === 0) return null;
  return `# Places in their app\nName these as their app does, with the link:\n${named
    .map((id) =>
      placeName(id) === shownName(id, locale, to)
        ? `- ${linked(id, locale, to)}`
        : `- ${placeName(id)}: ${linked(id, locale, to)}`,
    )
    .join("\n")}`;
}
