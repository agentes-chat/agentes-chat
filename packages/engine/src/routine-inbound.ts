import { connectorSubject, type InboundItem, inboundSource } from "./connector-triggers";
import { WRITERS } from "./git/github-routines";
import type { RoutineEvent } from "./routines";

type Payload = Record<string, unknown>;

const record = (v: unknown): Payload | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Payload) : null;

/** The events a run carries: one, or the list it gathered (`mergeEvents`). */
const eventsOf = (event: Payload): Payload[] =>
  Array.isArray(event.events) ? event.events.map((e) => record(e) ?? {}) : [event];

/** A pull request event only people with write access to its repository wrote, nobody from a fork. */
function githubFromTeam(event: Payload): boolean {
  const trust = record(event.trust);
  if (!trust || trust.fromFork === true) return false;
  const writer = (v: unknown) => typeof v === "string" && WRITERS.includes(v);
  if (trust.openedByOurAgent !== true && !writer(trust.prAuthorAssociation)) return false;
  return !("commentAuthorAssociation" in trust) || writer(trust.commentAuthorAssociation);
}

/**
 * Who writes what each routine event carries (ADR 0294): `outside`, anyone (an email, a message to the workspace's
 * Telegram bot, an end user's input in a Sentry error); `team`, only the workspace's people and systems (an issue a
 * person filed, a deploy); `hook`, its routine's webhook settings decide (`inboundOfRun`); a function, per event, from
 * what the provider verified. A run outside text fed is `RoutineBrief.inbound`: its reads of other people's records
 * ask, and servers are told (`fed: "event"`). A new event takes a side here.
 */
export const ROUTINE_EVENT_TEXT: Record<RoutineEvent, "outside" | "team" | "hook" | ((event: Payload) => boolean)> = {
  "sentry.issue_created": "outside",
  "github.pr_opened": (e) => !githubFromTeam(e),
  "github.pr_updated": (e) => !githubFromTeam(e),
  "github.pr_comment": (e) => !githubFromTeam(e),
  "github.pr_closed": (e) => !githubFromTeam(e),
  "issue.created": "team",
  "deploy.succeeded": "team",
  "email.received": "outside",
  "webhook.received": "hook",
  "telegram.message": "outside",
};

/** What an email run's messages are about: each one, its thread, and its sender when the provider verified it. */
const mailItems = (event: Payload): InboundItem[] =>
  (Array.isArray(event.messages) ? event.messages : []).map((m) => {
    const mail = record(m) ?? {};
    return {
      ids: [mail.id, mail.threadId].filter((v): v is string => typeof v === "string" && v !== ""),
      sender: typeof mail.verifiedFrom === "string" ? mail.verifiedFrom : null,
    };
  });

/** Telegram's own id of who wrote each message (a private chat's id is that same id). */
const telegramItems = (event: Payload): InboundItem[] =>
  eventsOf(event).map((e) => ({ ids: [], sender: typeof e.from_id === "string" && e.from_id ? e.from_id : null }));

/** The Sentry issue each error is (its id and address, as Sentry's signed call says). */
const sentryItems = (event: Payload): InboundItem[] =>
  eventsOf(event).map((e) => ({
    ids: [e.issueId, e.url].filter((v): v is string => typeof v === "string" && v !== ""),
    sender: null,
  }));

/** A connector's calls, as its provider verified them (`EventDef.subject`). */
const hookItems = (event: Payload, source: unknown): InboundItem[] =>
  (Array.isArray(event.calls) ? event.calls : []).map(
    (c) => connectorSubject(source, String(record(c)?.body ?? "")) ?? { ids: [], sender: null },
  );

/** At most this many identifiers on a brief. */
const MAX_ABOUT = 50;

/**
 * Whether outside text fed a routine's run (`inbound`), and what it is about (`RoutineBrief.about`, `within`): the ids
 * of the items that started it, and the one sender's verified address or id when every item has it and it is the
 * same; several senders, or one unverified, and no sender is named.
 */
export function inboundOfRun(
  event: Payload | null,
  hook: { source: unknown; trusted: boolean } | null,
): { inbound: boolean; about: string[]; within: string[] } {
  const none = { inbound: false, about: [], within: [] };
  const type = event?.type as RoutineEvent | undefined;
  const side = type && ROUTINE_EVENT_TEXT[type];
  if (!event || !side || side === "team") return none;
  let items: InboundItem[];
  if (side === "hook") {
    // A plain webhook is `webhook`; a hook the team marked as its own is no outside text.
    if (!hook?.source || hook.trusted || !inboundSource(hook.source)) return none;
    items = hookItems(event, hook.source);
  } else if (typeof side === "function") {
    if (!eventsOf(event).some(side)) return none;
    items = [];
  } else {
    const of = { "email.received": mailItems, "telegram.message": telegramItems, "sentry.issue_created": sentryItems };
    items = (of[type as keyof typeof of] ?? (() => []))(event);
  }
  const senders = new Set(items.map((i) => i.sender ?? ""));
  const [sender] = senders;
  const about = [...new Set([...items.flatMap((i) => i.ids), ...(senders.size === 1 && sender ? [sender] : [])])];
  const within = [...new Set(items.flatMap((i) => i.within ?? []))];
  return { inbound: true, about: about.slice(0, MAX_ABOUT), within: within.slice(0, MAX_ABOUT) };
}
