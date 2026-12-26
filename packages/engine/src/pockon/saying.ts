import { bytesOf, POCKON_MAX_BYTES } from "./service";

/** Costly work an agent offers on its own has more answers than a gadget's screen holds: the app decides it. */
const APP_CARDS = new Set<unknown>(["autonomy_proposal"]);

/** The cards with a yes or a no of their own (`pockonCard`). */
export type PockonCardKind = "event" | "run" | "settings" | "team";

/** The changes that wait for this person's tap under an agent's reply (`showRows`), not on a card of their own. */
export function changesUnder(meta: Record<string, unknown> | null) {
  const updates = Array.isArray(meta?.memoryUpdates) ? (meta.memoryUpdates as Record<string, unknown>[]) : [];
  const asked = updates.filter((u) => Array.isArray(u.proposalIds) && typeof u.requestedByUserId === "string");
  const forUserId = asked[0]?.requestedByUserId as string | undefined;
  return forUserId ? { forUserId, proposalIds: asked.flatMap((u) => u.proposalIds as string[]) } : null;
}

export function cardKindOf(meta: Record<string, unknown> | null): PockonCardKind | null {
  if (typeof meta?.calendarProposalId === "string") return "event";
  if (meta?.missionCommand) return "run";
  const kind = (meta?.actionCard as { kind?: unknown } | undefined)?.kind;
  if (kind === "team_proposal") return "team";
  return kind === "settings_proposal" || changesUnder(meta) ? "settings" : null;
}

/** What of an agent's message goes to the gadget: its words, a line before slow work, or nothing (the app's own). */
export function sayingOf(meta: Record<string, unknown> | null) {
  if (!meta) return "reply" as const;
  if (meta.notice || meta.consultation || meta.toAgent || meta.approval || meta.approvalId) return null;
  if (String(meta.confidential) === "true") return null;
  if (meta.canceled) return null; // the note of a stop: `ended` tells it
  if (cardKindOf(meta) && !changesUnder(meta)) return "card" as const;
  if (meta.missionDecision) return "question" as const;
  if (meta.actionCard) {
    return APP_CARDS.has((meta.actionCard as { kind?: unknown }).kind) ? ("open_app" as const) : null;
  }
  if (meta.sayNow || meta.bodyCode) return "progress" as const;
  // What only the app can do (a secret, the person's location, the browser's help): the gadget says to open it.
  if (meta.browserHandoff || meta.secretRequest) return "open_app" as const;
  if (meta.question) {
    return (meta.question as { kind?: unknown }).kind === "location" ? ("open_app" as const) : ("question" as const);
  }
  return "reply" as const;
}

/** The text cut to what fits in one event, `more` when the rest stays in the app. */
export function fitted<T extends { text: string; more: boolean }>(data: T): T {
  const chars = [...data.text];
  while (bytesOf(data) > POCKON_MAX_BYTES && chars.length) {
    chars.length = Math.floor(chars.length * 0.9);
    data.text = `${chars.join("").trimEnd()}…`;
    data.more = true;
  }
  return data;
}
