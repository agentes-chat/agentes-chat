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
  workspace: string;
  writers?: AgentEmailWriters | undefined;
}

const HELD = new Set(["phishing", "injection", "virus", "risky_attachment"]);
const UNKNOWN_SENDER = new Set(["failed_auth", "unauthenticated_sender"]);

/** Why an email was set aside unread. A code this build doesn't know was still held for safety. */
export function heldText(t: TFunction, reason: string | null) {
  if (reason && HELD.has(reason)) return t(`mobile.agentMail.held.${reason}`);
  return reason && UNKNOWN_SENDER.has(reason)
    ? t("mobile.agentMail.held.sender")
    : t("mobile.agentMail.held.unchecked");
}

const UNANSWERED = new Map([
  ["automatic", "automatic"],
  ["archived", "archived"],
  ["workspace_paused", "workspace"],
  ["audience", "audience"],
  ["limit", "limit"],
  ["sending_paused", "sending"],
  ["undeliverable", "undeliverable"],
  ["run_failed", "failed"],
]);

/** Why an email got no answer; null for a reason this build doesn't know, or one that no longer holds. */
export function unansweredText(t: TFunction, reason: string | null, { writers, ...names }: EmailNames) {
  if (reason === "unverified") return t("mobile.agentMail.held.sender");
  // Who may write can have changed since: only the rule there is now is said.
  if (reason === "not_allowed")
    return writers === "team" || writers === "list" ? t(`mobile.agentMail.unanswered.${writers}`, names) : null;
  const key = reason ? UNANSWERED.get(reason) : null;
  return key ? t(`mobile.agentMail.unanswered.${key}`, names) : null;
}

export interface EmailMark {
  icon: IconName;
  text: string;
  /** It waits on a person, or it went wrong. */
  tone: "neutral" | "wait" | "danger";
}

/** How a conversation stands in the list, and why under it; null when there is nothing to say. */
export function threadMark(
  t: TFunction,
  { state, reason }: Pick<AgentEmailThread, "state" | "reason">,
  names: EmailNames,
): (EmailMark & { why: string | null }) | null {
  switch (state) {
    case "waiting":
      return { icon: "wait", text: t("mobile.agentMail.state.waiting"), tone: "wait", why: null };
    case "held":
      return { icon: "shield", text: heldText(t, reason), tone: "neutral", why: null };
    case "failed":
      return {
        icon: "x",
        text: t("mobile.agentMail.state.failed"),
        tone: "danger",
        why: reason === "bounced" ? t("mobile.agentMail.unanswered.undeliverable") : null,
      };
    case "not_answered":
      return {
        icon: "info",
        text: t("mobile.agentMail.state.not_answered"),
        tone: "neutral",
        why: unansweredText(t, reason, names),
      };
    default:
      return null;
  }
}

/** The line under one email: how it went out, or what became of it. `approver`: the name of who approved it. */
export function itemMark(
  t: TFunction,
  item: Pick<AgentEmailItem, "direction" | "state" | "reason" | "sentBy">,
  approver: string | null,
  names: EmailNames,
): EmailMark | null {
  if (item.direction === "in") {
    if (item.state === "held") return { icon: "shield", text: heldText(t, item.reason), tone: "neutral" };
    const why = item.reason ? unansweredText(t, item.reason, names) : null;
    return why ? { icon: "info", text: why, tone: "neutral" } : null;
  }
  switch (item.state) {
    case "sending":
      return { icon: "clock", text: t("mobile.agentMail.thread.sending"), tone: "neutral" };
    case "bounced":
      return {
        icon: "x",
        text: item.reason === "soft_bounce" ? t("mobile.agentMail.state.failed") : t("mobile.agentMail.thread.bounced"),
        tone: "danger",
      };
    case "failed":
      return { icon: "x", text: t("mobile.agentMail.state.failed"), tone: "danger" };
    case "complained":
      return { icon: "info", text: t("mobile.agentMail.thread.complained"), tone: "danger" };
    default:
      if (approver)
        return { icon: "check", text: t("mobile.agentMail.thread.approvedBy", { name: approver }), tone: "neutral" };
      return item.sentBy === "itself"
        ? { icon: "replyTo", text: t("mobile.agentMail.thread.byItself"), tone: "neutral" }
        : null;
  }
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
  workspace: string,
  /** "Friday, 9:00 PM", in the person's language and zone. */
  when: (iso: string) => string,
): { title: string; text: string; paused: boolean } | null {
  if (!health?.metric || health.status === "ok") return null;
  const paused = health.status === "paused";
  const bounce = health.metric === "bounce";
  const facts = {
    workspace,
    rate: smallPercent(locale, health.rate),
    limit: smallPercent(locale, paused ? health.limit : PAUSES_AT[health.metric]),
  };
  if (paused)
    return {
      title: health.resumesAt
        ? t("mobile.agentMail.notice.pausedTitle", { when: when(health.resumesAt) })
        : t("mobile.agentMail.notice.pausedNow"),
      text: bounce ? t("mobile.agentMail.notice.pausedBounce", facts) : t("mobile.agentMail.notice.pausedSpam", facts),
      paused,
    };
  return {
    title: bounce ? t("mobile.agentMail.notice.bounceTitle", facts) : t("mobile.agentMail.notice.spamTitle", facts),
    text: bounce ? t("mobile.agentMail.notice.bounceText", facts) : t("mobile.agentMail.notice.spamText", facts),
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

export type DomainView = "none" | "making" | "records" | "ready" | "moving" | "used" | "broken" | "lost" | "expired";

/** What the own domain's screen shows. `lost`: the email provider no longer has it, and no record brings it back. */
export function domainView(domain: EmailDomain | null | undefined): DomainView {
  if (!domain) return "none";
  if (domain.state === "expired") return "expired";
  if (domain.state === "pending") return domain.records ? "records" : "making";
  if (!domain.records) return "lost";
  if (domain.state === "broken") return "broken";
  if (domain.moving > 0) return "moving";
  return domain.inUse ? "used" : "ready";
}

/** The records as one text to paste or to send to who manages the DNS: a block each. */
export const recordsText = (t: TFunction, records: readonly EmailDomainRecord[]) =>
  records
    .map((r) =>
      [
        r.type,
        `${t("mobile.agentMail.domain.name")}: ${r.host}`,
        `${t("mobile.agentMail.domain.value")}: ${r.value}`,
        ...(r.priority === null ? [] : [`${t("mobile.agentMail.domain.priority")}: ${r.priority}`]),
      ].join("\n"),
    )
    .join("\n\n");

/** The first letters a domain's example uses: an agent of theirs, else a made-up one. */
export const exampleAgent = (agents: readonly Pick<Agent, "name" | "handle">[]) =>
  agents[0] ?? { name: "Ada", handle: "ada" };
