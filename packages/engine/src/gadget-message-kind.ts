/** What a voice gadget does with an agent's message: speak it, show it as a line, say to open the app, or skip it. */
export type GadgetMessageKind = "reply" | "progress" | "ask" | "hidden";

/**
 * What kind of card a message of an agent is on a voice gadget (a Charm): one that waits on the person, a line before
 * slow work, or a reply.
 */
export function gadgetMessageKind(meta: Record<string, unknown> | null | undefined): GadgetMessageKind {
  if (!meta) return "reply";
  // What the apps never show as the agent's words: the server's notes to the agent (often in English), the question
  // it put to a colleague and the colleague's answer to it. The person hears only the agent they asked.
  if (meta.notice || meta.consultation || meta.toAgent) return "hidden";
  // The agent's "no AI" card: the run's failure tells the gadget why, every time (the card is posted once).
  if (meta.noAi && !(meta.noAi as { standIn?: unknown }).standIn) return "hidden";
  // What only the app can do (the desktop's help, a secret, a question with choices): the gadget says to open it.
  if (meta.browserHandoff || meta.secretRequest || meta.question) return "ask";
  // Cards: an approval or a proposal becomes a decision (`decisionOfCard`); any other card is the app's.
  if (meta.actionCard || meta.approval || meta.approvalId) return "hidden";
  // A recording's minutes (ADR 0320): the Charm hears of them as `rec.done`, never as a reply read aloud.
  if (meta.charmRecap) return "hidden";
  // A line the server writes for the agent ("this will take a while", "stopped by"): a status, not a reply.
  if (meta.sayNow || meta.bodyCode) return "progress";
  return "reply";
}
