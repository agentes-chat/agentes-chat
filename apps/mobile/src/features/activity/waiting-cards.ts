import type { AppNotification, Approval, NotificationKind } from "@agenteschat/client";
import { asOfNow } from "@agenteschat/client/lib/approval-card";
import { upperFirst } from "@agenteschat/client/lib/format";
import { briefQuestion } from "@agenteschat/client/lib/inbox-brief";
import { usageLimitLine } from "@agenteschat/client/lib/person-usage";
import type { TFunction } from "i18next";
import { dashboardWaitingCard } from "../dashboards/logic";
import { joinRequestLine, placeOf, waitingCardOf } from "./logic";

/**
 * What waits on you as the inbox's cards: which ones there are, and in what order they stand while you go through them.
 */

/** How many the strip at the top holds. Past them, what waits is read down the page, in its own filter. */
export const STRIP_MOST = 8;

/** One card: a notification, with the request it is about once that is known. */
export interface WaitingOne {
  key: string;
  n: AppNotification;
  approval?: Approval;
}

const requestKey = (id: string) => `approval:${id}`;

/**
 * The cards of what waits (`activitySections`), in its order. Requests that share a card in the conversation have one
 * notification, and each is a decision of its own: a card for every one still `mine` to decide. One decided or out of
 * time has none, whatever its notification still says; one somebody else decides has its card, which says whose it is.
 * `known`: the requests read so far. One not among them yet is a card that opens it, and keeps its place as it comes.
 */
export function waitingOnes(
  waiting: readonly AppNotification[],
  known: ReadonlyMap<string, Approval>,
  mine: readonly Approval[],
  now = Date.now(),
): WaitingOne[] {
  const ones = new Map<string, WaitingOne>();
  const add = (one: WaitingOne) => {
    if (!ones.has(one.key)) ones.set(one.key, one);
  };
  for (const n of waiting) {
    const id = n.kind === "approval" ? n.source.approvalId : undefined;
    const asked = id ? known.get(id) : undefined;
    if (!id) add({ key: n.id, n });
    else if (!asked) add({ key: requestKey(id), n });
    else {
      const together = mine.filter((a) => a.id === id || (a.messageId && a.messageId === asked.messageId));
      for (const approval of together) add({ key: requestKey(approval.id), n, approval });
      if (together.length === 0 && asOfNow(asked, now).status === "pending")
        add({ key: requestKey(id), n, approval: asked });
    }
  }
  return [...ones.values()];
}

/**
 * The cards in the order they stand while they are on screen. Each keeps its place among those already `drawn`: a request
 * that comes as the finger goes down for "Approve" must not take the place under it, so what came since stands after
 * them. One gone from what waits (`next`) stays where it is as long as `stays` gives it back.
 */
export function steadyCards(
  drawn: readonly WaitingOne[],
  next: readonly WaitingOne[],
  stays: (one: WaitingOne) => WaitingOne | null,
): WaitingOne[] {
  const left = new Map(next.map((one) => [one.key, one]));
  const kept: WaitingOne[] = [];
  for (const was of drawn) {
    const one = left.get(was.key) ?? stays(was);
    if (one) kept.push(one);
    left.delete(was.key);
  }
  return [...kept, ...left.values()];
}

/** What waits, as its card says it. */
export interface WaitingWords {
  /** Who asks, at the card's head. Nobody for who wants to join: they aren't in the workspace yet. */
  name: string;
  /** Where it happened, when nothing else on the card says it. */
  place: string;
  /** What it takes, the card's one strong line. */
  title: string;
  /** Why, or what about. */
  why: string;
}

/**
 * The words of a waiting notification that isn't a request read yet: its sentence (`useNoticeTitle`) taken apart where it
 * opens with who asks, so the head says who and the title what they want; a question by its own words. `name`: whoever
 * leads the card, for a sentence that names nobody first.
 */
export function waitingWords(
  t: TFunction,
  n: AppNotification,
  { parts, names, title: sentence }: { parts: readonly string[]; names: string; title: string },
  name: string,
  locale: string,
): WaitingWords {
  const question = briefQuestion(n, locale);
  const [before = "", did = ""] = parts;
  const opens = parts.length === 2 && names !== "" && before.trim() === "" && did.trim() !== "";
  const who = opens ? names : name;
  const says = opens ? upperFirst(did.trim(), locale) : sentence;
  const title = question?.title || (n.kind === "join_request" ? joinRequestLine(t, n).text : says);
  const why = question ? question.detail : whyOf(t, n);
  const place = placeOf(n);
  return { name: who, title, why, place: [who, title, why].some((part) => part.includes(place)) ? "" : place };
}

function whyOf(t: TFunction, n: AppNotification): string {
  switch (n.kind) {
    // The title is all there is to say.
    case "join_request":
    case "team_watch":
    case "budget_paused":
      return "";
    // The agent's own words. The server's English title of what it would do waits for the request itself.
    case "approval":
      return n.latest.text ?? "";
    case "usage_limit":
      return usageLimitLine(t, n);
    case "talk_request":
      return t("talkAsk.requestSub");
    default: {
      const say = t as unknown as (key: string, values?: Record<string, unknown>) => string;
      return dashboardWaitingCard(n, say)?.title ?? waitingCardOf(n).title;
    }
  }
}

/** What is decided on the screen its card opens, and not only read there. */
const REVIEWED: ReadonlySet<NotificationKind> = new Set<NotificationKind>([
  "approval",
  "join_request",
  "usage_limit",
  "change_request",
  "talk_request",
  "dashboard_proposal",
]);

/** The word on a waiting card's one key, by what it takes. */
export const waitingVerb = (kind: NotificationKind): "answer" | "review" | "open" =>
  kind === "agent_question" ? "answer" : REVIEWED.has(kind) ? "review" : "open";
