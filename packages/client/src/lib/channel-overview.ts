import type { TFunction } from "i18next";
import type { ChannelOverviewRow } from "../api/types";
import { relativeTime } from "./format";

/*
 * Settings › Channels (ADR 0309), web and phone: what each row is, which filters keep it, the line of facts under its
 * name and which actions its menu offers. Pure. Every action is the route the channel's own page already uses, with
 * that route's check: this screen decides only what is worth offering, never who may do it.
 */

/** A channel's type in the list: its layout, or voice for a voice channel (ADR 0298), whatever its layout. */
export type ChannelOverviewKind = "chat" | "forum" | "alerts" | "voice";
export const CHANNEL_OVERVIEW_KINDS: readonly ChannelOverviewKind[] = ["chat", "forum", "alerts", "voice"];

export const channelOverviewKind = (c: Pick<ChannelOverviewRow, "layout" | "voice">): ChannelOverviewKind =>
  c.voice ? "voice" : c.layout;

export interface ChannelOverviewFilters {
  query: string;
  kind: ChannelOverviewKind | "all";
  visibility: "public" | "private" | "all";
  /** Active channels by default: the archived ones are one choice away. */
  state: "active" | "archived" | "all";
}

export const CHANNEL_OVERVIEW_FILTERS: ChannelOverviewFilters = {
  query: "",
  kind: "all",
  visibility: "all",
  state: "active",
};

/** Lower case without accents, so "Diseño" finds "diseno". */
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The rows the filters keep, in the server's order (active first, then by name). */
export function filterChannelOverview(
  rows: readonly ChannelOverviewRow[],
  f: ChannelOverviewFilters,
): ChannelOverviewRow[] {
  const words = plain(f.query.trim().replace(/^#/, "")).split(/\s+/).filter(Boolean);
  return rows.filter((c) => {
    if (f.kind !== "all" && channelOverviewKind(c) !== f.kind) return false;
    if (f.visibility !== "all" && c.visibility !== f.visibility) return false;
    if (f.state === "active" && c.archivedAt) return false;
    if (f.state === "archived" && !c.archivedAt) return false;
    if (words.length === 0) return true;
    const text = plain([c.name, c.topic, c.sector?.name ?? "", ...(c.apps ?? []).map((a) => a.name)].join(" "));
    return words.every((w) => text.includes(w));
  });
}

/** Whether any filter but the default is on: the empty state then offers to clear them. */
export const channelOverviewFiltered = (f: ChannelOverviewFilters) =>
  f.query.trim() !== "" || f.kind !== "all" || f.visibility !== "all" || f.state !== "active";

/** How many channels are active and archived, for the state filter's words. */
export function channelOverviewCounts(rows: readonly ChannelOverviewRow[]) {
  const archived = rows.filter((c) => c.archivedAt).length;
  return { active: rows.length - archived, archived, all: rows.length };
}

/**
 * The line under a channel's name: its sector, who is in it, the apps that read it and its last activity, each only
 * where the server sent it (`inside`); a private channel the reader isn't in says so instead.
 */
export function channelOverviewFacts(t: TFunction, locale: string, c: ChannelOverviewRow, now = new Date()): string {
  const parts: string[] = [];
  if (c.sector) parts.push(c.sector.name);
  if (c.archivedAt) {
    parts.push(t("channel.archivedOn", { date: relativeTime(t, locale, c.archivedAt, now) }));
  }
  if (!c.inside) {
    parts.push(t("channelsAdmin.notInside"));
    return parts.join(" · ");
  }
  parts.push(t("channelsAdmin.people", { count: c.people ?? 0 }));
  if (c.agents) parts.push(t("channelsAdmin.agents", { count: c.agents }));
  if (c.apps?.length) parts.push(t("channelsAdmin.apps", { names: c.apps.map((a) => a.name).join(", ") }));
  if (!c.archivedAt) {
    parts.push(
      c.lastActivityAt
        ? t("channelsAdmin.lastActivity", { when: relativeTime(t, locale, c.lastActivityAt, now) })
        : t("channelsAdmin.noActivity"),
    );
  }
  return parts.join(" · ");
}

/** What a row's menu offers. */
export type ChannelOverviewAction =
  | "open"
  | "edit"
  | "layout"
  | "visibility"
  | "members"
  | "alertRules"
  | "archive"
  | "unarchive";

/**
 * The actions worth offering on a row, in the menu's order. An archived channel only comes back (its page, its
 * settings and its members are closed until then). Opening it, its layout, its members and an alerts channel's rules
 * live on its page, which the reader reads only when `inside`. #general is never archived nor renamed, as the server
 * says (`archiveChannel`, `updateChannel`).
 */
export function channelOverviewActions(c: ChannelOverviewRow): ChannelOverviewAction[] {
  if (c.archivedAt) return ["unarchive"];
  const general = c.name === "general";
  const out: ChannelOverviewAction[] = [];
  if (c.inside) out.push("open");
  out.push("edit");
  if (c.inside && !c.voice) out.push("layout");
  if (!general) out.push("visibility");
  if (c.inside) out.push("members");
  if (c.inside && c.layout === "alerts" && !c.voice) out.push("alertRules");
  if (!general) out.push("archive");
  return out;
}
