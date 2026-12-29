import type { TFunction } from "i18next";
import type { ConnectionResource, ConnectionResourceKind, ConnectionResources } from "../api/types";
import type { ConnectedItem } from "./connected";
import { joinNames } from "./format";

/**
 * Which ad accounts and Pages a Meta Ads connection's agents use (ADR 0170): the same rules on the web and the phone.
 */

export const RESOURCE_KINDS: ConnectionResourceKind[] = ["adAccounts", "pages"];

type List = ConnectionResources[ConnectionResourceKind];

/** Our own Meta Ads connection, signed in: through Composio, Composio holds the account. */
export const hasResources = (item: ConnectedItem | null | undefined) =>
  item?.def?.id === "meta-ads" && !item.custom && !item.needsReconnect;

export const resourceOn = (list: List, id: string) => list.chosen === null || list.chosen.includes(id);

/** What to save after checks move: null when all are on, so what is shared later is on too. */
export function resourcesAfter(list: List, ids: readonly string[], on: boolean): string[] | null {
  const items = list.items ?? [];
  const next = items.filter((r) => (ids.includes(r.id) ? on : resourceOn(list, r.id))).map((r) => r.id);
  return next.length === items.length ? null : next;
}

/** Nothing to pick: none, or the only one, which agents use already. */
export const nothingToChoose = (list: List) =>
  list.items !== null && list.items.length < 2 && list.items.every((r) => resourceOn(list, r.id));

/** "1 of 3 Pages". */
export const resourcesCount = (t: TFunction, kind: ConnectionResourceKind, list: List) =>
  t(`connectorUse.resources.${kind}Of`, {
    chosen: (list.items ?? []).filter((r) => resourceOn(list, r.id)).length,
    count: list.items?.length ?? 0,
  });

/** The choice in a row's words: how many of each kind, the only one by its name. Null: nothing shared, or not read. */
export function resourcesText(t: TFunction, data: ConnectionResources | undefined) {
  const parts = RESOURCE_KINDS.flatMap((kind) => {
    const list = data?.[kind];
    const only = list?.items?.[0];
    if (!list || !only) return [];
    return [nothingToChoose(list) ? only.name : resourcesCount(t, kind, list)];
  });
  return parts.length > 0 ? joinNames(parts, t) : null;
}

/** Under a name: its id as Meta shows it, and the business an ad account is of. */
export const resourceLine = (t: TFunction, r: ConnectionResource) =>
  r.owner ? `${r.id} · ${t("connectorUse.resources.business", { name: r.owner })}` : r.id;

/** Past this many rows the list gets a search, as "Pick agents" does. */
const SEARCH_FROM = 7;

export const resourcesSearched = (data: ConnectionResources) =>
  RESOURCE_KINDS.reduce((n, kind) => n + (data[kind].items?.length ?? 0), 0) >= SEARCH_FROM;

/** By name, id or business. */
export function resourcesFound(list: List, query: string) {
  const q = query.trim().toLocaleLowerCase();
  return (list.items ?? []).filter((r) => `${r.name} ${r.id} ${r.owner ?? ""}`.toLocaleLowerCase().includes(q));
}
