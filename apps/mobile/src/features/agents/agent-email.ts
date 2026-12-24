import type {
  Agent,
  AgentEmailHealth,
  AgentEmailItem,
  AgentEmailThread,
  AgentEmailWriters,
  EmailDomain,
  EmailDomainRecord,
} from "@agenteschat/client";
import { numberFormat } from "@agenteschat/client/lib/format";
import type { TFunction } from "i18next";
import type { IconName } from "@/ui";

/*
 * What the screens of an agent's own email (ADR 0333) say and decide before they draw: why an email was set aside or
 * got no answer, how the workspace's emails fare, how an own domain stands. Pure, so it is unit-tested.
 */

/** Whose email it is, for the sentences that name them. `writers`: absent until its settings are read. */
export interface EmailNames {
  name: string;
  org: string;
  writers?: AgentEmailWriters | undefined;
}

const HELD = new Map([
  ["phishing", "phishing"],
  ["injection", "orders"],
  ["virus", "virus"],
  ["risky_attachment", "file"],
  ["failed_auth", "sender"],
  ["unauthenticated_sender", "sender"],
]);

/** Why an email was set aside unread. A code this build doesn't know was still held for safety. */
export const heldText = (t: TFunction, reason: string | null) =>
  t(`mobile.agentMail.reason.${HELD.get(reason ?? "") ?? "unchecked"}`);

const UNANSWERED = new Map([
  ["automatic", "automatic"],
  ["unverified", "sender"],
  ["archived", "archived"],
  ["workspace_paused", "workspace"],
  ["audience", "audience"],
  ["limit", "limit"],
  ["sending_paused", "sending"],
  ["undeliverable", "undeliverable"],
]);

/**
 * Why an email got no answer; null for a run that failed, a reason this build doesn't know, and a rule on who may write
 * that has changed since.
 */
export function unansweredText(t: TFunction, reason: string | null, { writers, ...names }: EmailNames) {
  if (reason === "not_allowed")
    return writers === "team" || writers === "list" ? t(`mobile.agentMail.reason.${writers}`, names) : null;
  const key = UNANSWERED.get(reason ?? "");
  return key ? t(`mobile.agentMail.reason.${key}`, names) : null;
}

export interface EmailMark {
  icon: IconName;
  text: string;
  /** It waits on a person, or it went wrong. */
  tone: "neutral" | "wait" | "danger";
}

/** How a conversation stands in the list; null when it goes on by itself. */
export function threadMark(
  t: TFunction,
  { state, reason }: Pick<AgentEmailThread, "state" | "reason">,
  names: EmailNames,
): EmailMark | null {
  switch (state) {
    case "waiting":
      return { icon: "wait", text: t("mobile.agentMail.filter.waiting"), tone: "wait" };
    case "held":
      return { icon: "shield", text: heldText(t, reason), tone: "neutral" };
    case "failed":
      return { icon: "x", text: t("mobile.agentMail.notDelivered"), tone: "danger" };
    case "not_answered":
      return {
        icon: "info",
        text: unansweredText(t, reason, names) ?? t("mobile.agentMail.notAnswered"),
        tone: "neutral",
      };
    default:
      return null;
  }
}

/** What became of an email the agent sent, when that is something to know; null once it is simply sent. */
function sentMark(t: TFunction, { state, reason }: Pick<AgentEmailItem, "state" | "reason">): EmailMark | null {
  switch (state) {
    case "sending":
      return { icon: "clock", text: t("mobile.agentMail.thread.sending"), tone: "neutral" };
    case "bounced":
      return {
        icon: "x",
        text: t(`mobile.agentMail.thread.${reason === "soft_bounce" ? "cameBack" : "bounced"}`),
        tone: "danger",
      };
    case "complained":
      return { icon: "info", text: t("mobile.agentMail.thread.spam"), tone: "danger" };
    case "failed":
      return { icon: "x", text: t("mobile.agentMail.thread.failed"), tone: "danger" };
    default:
      return null;
  }
}

/**
 * The lines under one email: why it was held or got no answer, or who let the agent's own out and what became of it.
 * `answers`: something came in before it. `nameOf`: a member's name, null for one who left.
 */
export function itemMarks(
  t: TFunction,
  item: Pick<AgentEmailItem, "direction" | "state" | "reason" | "sentBy">,
  { answers, nameOf }: { answers: boolean; nameOf: (userId: string) => string | null },
  names: EmailNames,
): EmailMark[] {
  if (item.state === "held") {
    const facts = { name: names.name, reason: heldText(t, item.reason) };
    return [{ icon: "shield", text: t("mobile.agentMail.thread.heldBack", facts), tone: "neutral" }];
  }
  if (item.direction === "in") {
    const reason = unansweredText(t, item.reason, names);
    return reason ? [{ icon: "info", text: t("mobile.agentMail.thread.unanswered", { reason }), tone: "neutral" }] : [];
  }
  const marks: EmailMark[] = [];
  if (item.sentBy === "itself")
    marks.push({
      icon: "replyTo",
      text: t(answers ? "mobile.agentMail.thread.answeredItself" : "mobile.agentMail.thread.sentItself"),
      tone: "neutral",
    });
  else if (item.sentBy) {
    const person = nameOf(item.sentBy.userId);
    marks.push({
      icon: "check",
      text: person ? t("mobile.agentMail.thread.approvedBy", { person }) : t("mobile.agentMail.thread.approvedByGone"),
      tone: "neutral",
    });
  }
  const sent = sentMark(t, item);
  return sent ? [...marks, sent] : marks;
}

/** Shares of bounces and complaints are fractions of a percent: "0.06%" never reads "<1%". */
export const smallPercent = (locale: string, share: number) =>
  numberFormat(locale, { style: "percent", maximumFractionDigits: share < 0.01 ? 2 : 1 }).format(share);

/** Where sending pauses, which a warning's own line (`limit`) comes before. */
const PAUSES_AT = { bounce: 0.05, complaint: 0.001 } as const;

/** What the workspace's bounces and complaints mean for whoever reads an agent's email; null while all is well. */
export function healthNotice(
  t: TFunction,
  locale: string,
  health: AgentEmailHealth | undefined,
  org: string,
  /** "Friday 9:00 PM", in the person's language and zone. */
  when: (iso: string) => string,
): { title: string; text: string; paused: boolean } | null {
  if (!health?.metric || health.status === "ok") return null;
  const paused = health.status === "paused";
  const bounce = health.metric === "bounce";
  const facts = {
    org,
    rate: smallPercent(locale, health.rate),
    limit: smallPercent(locale, paused ? health.limit : PAUSES_AT[health.metric]),
  };
  if (paused)
    return {
      title: health.resumesAt
        ? t("mobile.agentMail.health.paused", { when: when(health.resumesAt) })
        : t("mobile.agentMail.health.pausedOpen"),
      text: t(bounce ? "mobile.agentMail.health.pausedBounce" : "mobile.agentMail.health.pausedSpam", facts),
      paused,
    };
  return {
    title: t(bounce ? "mobile.agentMail.health.bouncing" : "mobile.agentMail.health.spam", facts),
    text: t(bounce ? "mobile.agentMail.health.bouncingText" : "mobile.agentMail.health.spamText", facts),
    paused,
  };
}

/** The writers' list with what was typed added: each once, a domain's "@" as the server keeps it. */
export const withWriters = (rules: readonly string[], typed: readonly string[]) => [...new Set([...rules, ...typed])];

/**
 * The address a new agent will get, or null where the workspace has none yet. The server gives a handle it keeps for
 * itself ("postmaster") another ending.
 */
export const newAddress = (handle: string, suffix: string | null | undefined) =>
  handle && suffix ? `${handle}${suffix}` : null;

/**
 * Where the workspace's own domain is. `making`: its records are on their way. `records`: they wait to be added.
 * `broken`: some are gone. `lost`: the email provider no longer has it, and no record brings it back. `expired`: never
 * finished. `letGo`: its records were gone for 30 days.
 */
export type DomainStage = "making" | "records" | "ready" | "used" | "broken" | "lost" | "expired" | "letGo";

/** Whether its records were all there once; false on a server that doesn't say. */
export const domainWasReady = (domain: EmailDomain) => "wasReady" in domain && domain.wasReady === true;

export function domainStage(domain: EmailDomain): DomainStage {
  if (domain.state === "expired") return domainWasReady(domain) ? "letGo" : "expired";
  if (!domain.records) return domain.state === "pending" ? "making" : "lost";
  if (domain.state === "pending") return "records";
  if (domain.state === "broken") return "broken";
  return domain.inUse ? "used" : "ready";
}

/** The domain's line in the settings: one true sentence for where it is. */
export function domainLine(t: TFunction, domain: EmailDomain) {
  const stage = domainStage(domain);
  if (stage === "used")
    return domain.moving > 0
      ? t("mobile.agentMail.domain.line.moving", { count: domain.moving })
      : t("mobile.agentMail.domain.line.used");
  if (stage === "ready") return t("mobile.agentMail.domain.line.unused");
  if (stage !== "records") return t(`mobile.agentMail.domain.line.${stage}`);
  const needed = (domain.records ?? []).filter((r) => !r.optional);
  if (needed.some((r) => r.conflict)) return t("mobile.agentMail.domain.line.conflict");
  return t("mobile.agentMail.domain.line.found", { found: needed.filter((r) => r.found).length, total: needed.length });
}

/** What a person still has to put right: the records that are gone, or all of them when none says so. */
export function missingRecords(records: readonly EmailDomainRecord[]) {
  const missing = records.filter((r) => !r.optional && (!r.found || r.conflict));
  return missing.length > 0 ? missing : records;
}

/** The records as one text to paste or to send to who manages the domain: a block each. */
export const recordsText = (t: TFunction, records: readonly EmailDomainRecord[]) =>
  records
    .map((r) =>
      [
        r.type,
        `${t("mobile.agentMail.domain.name")}: ${r.host}`,
        `${t("mobile.agentMail.domain.value")}: ${r.value}`,
        ...(r.priority === null ? [] : [t("mobile.agentMail.domain.priority", { number: r.priority })]),
      ].join("\n"),
    )
    .join("\n\n");

/** The first letters a domain's example uses: an agent of theirs, else a made-up one. */
export const exampleAgent = (agents: readonly Pick<Agent, "name" | "handle">[]) =>
  agents[0] ?? { name: "Ada", handle: "ada" };
