import type { Message } from "../api/types";
import { type SteerStoreState, steerStateIn } from "../realtime/steer";
import { type LiveRun, WORK_MISSED_MS, workingSinceOf } from "../realtime/streams";

/**
 * The runs at work in a conversation, for its working line: that line stands right under the newest message, so it
 * reads as the answer to it. Each run says where it stands with that message (`behind`): work that began before it was
 * written and hasn't taken it in is on something else (`other`), or reads it at its next pause (`next`). One that read
 * it is at it since it was written, so its clock never says more than the message's own age.
 *
 * Only people's messages wait for an answer. Whoever asked for the work compares it with their own latest message:
 * what others write after it doesn't make their request an earlier one. An answer to an agent's question goes back to
 * the work that asked, so it is no new message. One still on its way isn't either: the server says with it whose it is.
 */
export function runsOnLine<R extends LiveRun>(
  runs: readonly R[],
  messages: readonly Message[],
  meId: string | null,
  steer: SteerStoreState,
): R[] {
  return runs.map((run) => {
    const since = workingSinceOf(run);
    if (run.provisional || since === undefined) return run;
    const mine = meId !== null && messages.some((m) => m.id === run.triggerMessageId && m.author.id === meId);
    const newest = messages.findLast(
      (m) =>
        m.author.type === "person" &&
        (!mine || m.author.id === meId) &&
        !m.deleted &&
        !m.local &&
        !m.meta?.answersQuestionId,
    );
    if (!newest || newest.id === run.triggerMessageId) return run;
    const written = Date.parse(newest.createdAt);
    // The server's clock beside this device's: a few seconds apart say nothing.
    if (!(written > since + WORK_MISSED_MS)) return run;
    const sent = steerStateIn(steer, newest.id);
    const phase = sent?.runId === run.runId ? sent.state : null;
    if (phase === "waiting" || phase === "delivered") return { ...run, behind: "next" };
    if (phase || run.work?.some((w) => w.kind === "steer" && w.messageId === newest.id))
      return { ...run, workingSince: written };
    return { ...run, behind: "other" };
  });
}
