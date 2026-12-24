import type { PubSub } from "@agenteschat/adapters";
import { browserSite, PAGE_LIMITS } from "@agenteschat/adapters/browser-device";
import { and, type Database, eq, schema, sql } from "@agenteschat/db";
import { deliverNotice, publishDelivery } from "../delivery";
import { openDm } from "../dms";
import { ValidationError } from "../errors";
import type { Notice } from "../notices";
import type { BrowserDeviceRow } from "./devices";
import { requireGranted } from "./panel-chat";

const { messages } = schema;

/** When a watched value is news. `value`: the line it crosses. */
export type WatchWhen = { kind: "change" } | { kind: "below" | "above"; value: number };

export interface PageWatchNews {
  /** The extension's own id for this news: sent again after a lost answer, it tells the agent nothing twice. */
  id: string;
  url: string;
  title: string;
  /** What the person called the value, or the words beside it on the page. */
  label: string;
  was: string;
  /** Null: the page no longer shows it (signed out, changed), so the browser stopped watching. */
  now: string | null;
  when: WatchWhen;
}

const line = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);
const VALUE_MAX = 200;

const crossed = (when: WatchWhen) =>
  when.kind === "change"
    ? "changed"
    : when.kind === "below"
      ? `fell to ${when.value} or less, as they asked to be told`
      : `rose to ${when.value} or more, as they asked to be told`;

/**
 * A value on a page the person had their browser watch reached what they asked (ADR 0335 §6). The browser looked and
 * compared; this is the first the server hears of it. One notice in their conversation with the agent wakes a turn
 * that only reads and answers (`RunAuthority.answerOnly`): nobody clicks in their browser while they are away.
 */
export async function tellPageWatch(
  { db, pubsub }: { db: Database; pubsub: PubSub },
  device: BrowserDeviceRow,
  agentId: string,
  news: PageWatchNews,
) {
  await requireGranted(db, device, agentId);
  const site = browserSite(news.url);
  if (!site) throw new ValidationError("Not a web page");
  const { orgId, ownerUserId: personId } = device;
  const dm = await openDm(db, personId, orgId, { agentId }, { pubsub });
  const [told] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, dm.id),
        sql`${messages.meta}->'notice'->'refs'->>'watchId' = ${news.id}`,
      ),
    )
    .limit(1);
  if (told) return;
  const lost = news.now === null;
  const notice: Notice = {
    kind: "page_watch",
    ...(lost ? {} : { from: crossed(news.when) }),
    text: [
      `address: ${site.href}`,
      `title: ${line(news.title, PAGE_LIMITS.title) || site.host}`,
      `value: ${line(news.label, PAGE_LIMITS.title)}`,
      `was: ${line(news.was, VALUE_MAX)}`,
      ...(news.now === null ? [] : [`now: ${line(news.now, VALUE_MAX)}`]),
    ].join("\n"),
    refs: { personId, watchId: news.id, ...(lost ? { lost: "1" } : {}) },
  };
  const delivered = await db.transaction((tx) =>
    deliverNotice(tx, {
      orgId,
      agentId,
      channelId: dm.id,
      threadId: null,
      hop: 0,
      stretchId: null,
      notice,
      trigger: "dm",
    }),
  );
  await publishDelivery(pubsub, delivered).catch(() => {});
}
