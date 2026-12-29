import type { TFunction } from "i18next";
import type { NoticeFrom } from "../api/types";
import { namesText } from "./format";

/** Settings › Notifications › Selected: whose notifications I want, picked by name on the web and the phone alike. */

/** Everyone, every agent, or a role, a person or an agent by its id. */
export type NoticeFromKey = "people" | "agents" | `r:${string}` | `u:${string}` | `a:${string}`;

export const NOTICE_FROM_NOBODY: NoticeFrom = {
  allPeople: false,
  allAgents: false,
  roleIds: [],
  userIds: [],
  agentIds: [],
};

const LISTS = { r: "roleIds", u: "userIds", a: "agentIds" } as const;
const listOf = (key: NoticeFromKey) => LISTS[key.charAt(0) as keyof typeof LISTS];

/** Whether they are on the list by name. */
export function inNoticeFrom(from: NoticeFrom, key: NoticeFromKey): boolean {
  if (key === "people") return from.allPeople;
  if (key === "agents") return from.allAgents;
  return from[listOf(key)].includes(key.slice(2));
}

/** Already heard with everyone, or with every agent: there is nothing to add by name. */
export const coveredByAll = (from: NoticeFrom, key: NoticeFromKey): boolean =>
  key !== "people" && key !== "agents" && (key.startsWith("a:") ? from.allAgents : from.allPeople);

/** Put on the list or taken out of it. Everyone takes the place of the people and roles there, as all agents do. */
export function withNoticeFrom(from: NoticeFrom, key: NoticeFromKey, on: boolean): NoticeFrom {
  if (key === "people") return { ...from, allPeople: on, ...(on ? { roleIds: [], userIds: [] } : {}) };
  if (key === "agents") return { ...from, allAgents: on, ...(on ? { agentIds: [] } : {}) };
  const list = listOf(key);
  const rest = from[list].filter((id) => id !== key.slice(2));
  return { ...from, [list]: on ? [...rest, key.slice(2)] : rest };
}

export const noticesPeople = (from: NoticeFrom) => from.allPeople || from.roleIds.length + from.userIds.length > 0;
export const noticesAgents = (from: NoticeFrom) => from.allAgents || from.agentIds.length > 0;
export const noticesNobody = (from: NoticeFrom) => !noticesPeople(from) && !noticesAgents(from);

/** Who is still here among those picked: a role deleted, a person or an agent gone since has no name to show. */
export function presentFrom(from: NoticeFrom, here: ReadonlySet<NoticeFromKey>): NoticeFrom {
  const kept = (kind: keyof typeof LISTS) => from[LISTS[kind]].filter((id) => here.has(`${kind}:${id}`));
  return { ...from, roleIds: kept("r"), userIds: kept("u"), agentIds: kept("a") };
}

/** The same ones, in whatever order they were picked. */
export function sameNoticeFrom(a: NoticeFrom, b: NoticeFrom): boolean {
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((id) => y.includes(id));
  return (
    a.allPeople === b.allPeople &&
    a.allAgents === b.allAgents &&
    same(a.roleIds, b.roleIds) &&
    same(a.userIds, b.userIds) &&
    same(a.agentIds, b.agentIds)
  );
}

/** Who they are, by name, in the order of `named`: "Suporte, Ana e Nina", or "Ninguém" once all are gone. */
export function noticeFromText(t: TFunction, from: NoticeFrom, named: { key: NoticeFromKey; name: string }[]): string {
  const names = named.filter(({ key }) => inNoticeFrom(from, key)).map(({ name }) => name);
  return names.length === 0 ? t("noticePrefs.from.nobody") : namesText(t, names, 3);
}
