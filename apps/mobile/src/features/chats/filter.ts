import { type ConversationRow, LIST_FIRST, moreRows, rowBadge } from "./logic";

/*
 * Which conversations the home's list shows, chosen by the words over it (`ListFilters`). Pure.
 */

/** All of them, the ones with something I haven't read, or the ones where something waits on me. */
export const LIST_FILTERS = ["all", "unread", "waiting"] as const;
export type ListFilter = (typeof LIST_FILTERS)[number];

/** Whether something in a conversation waits on me (`waitsOnMe`, read with what the screen knows). */
type Waits = (row: ConversationRow) => boolean;

/** Its row carries a number: unread messages, or a mention of me in a channel I silenced. */
const unread = (row: ConversationRow) => rowBadge(row).count > 0;

/** The rows a filter keeps, in their order. */
export const filterRows = (rows: readonly ConversationRow[], filter: ListFilter, waits: Waits): ConversationRow[] =>
  filter === "unread" ? rows.filter(unread) : filter === "waiting" ? rows.filter(waits) : [...rows];

/** The conversations "Mark everything as read" reads: every one whose row carries a number. */
export const unreadIds = (rows: readonly ConversationRow[]): string[] =>
  rows.filter(unread).flatMap((row) => ("channelId" in row && row.channelId ? [row.channelId] : []));

/** How many conversations each filter keeps, said beside its word; none beside the whole list's. */
export const filterCounts = (rows: readonly ConversationRow[], waits: Waits): Record<ListFilter, number> => ({
  all: 0,
  unread: rows.filter(unread).length,
  waiting: rows.filter(waits).length,
});

/** What the list is showing: whose it is (a workspace's), which conversations, and how many rows each choice holds. */
export interface ListView {
  of: string;
  filter: ListFilter;
  held: Record<ListFilter, number>;
}

/** A workspace's list as it opens: all of the conversations, from the first rows. */
export const wholeList = (of: string): ListView => ({
  of,
  filter: "all",
  held: { all: LIST_FIRST, unread: LIST_FIRST, waiting: LIST_FIRST },
});

/** Another word chosen: its conversations, from the first rows. The ones on screen until they come keep theirs. */
export const showing = (view: ListView, filter: ListFilter): ListView =>
  view.filter === filter ? view : { ...view, filter, held: { ...view.held, [filter]: LIST_FIRST } };

/** The end of a choice's rows came near: some more of them. */
export function showingMore(view: ListView, filter: ListFilter): ListView {
  const held = moreRows(view.held[filter]);
  return held === view.held[filter] ? view : { ...view, held: { ...view.held, [filter]: held } };
}
