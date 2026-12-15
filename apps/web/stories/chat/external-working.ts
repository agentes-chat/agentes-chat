import type { FakeState } from "../../test/fake-api";
import { ATLAS_ID, ENG_ID } from "../app";
import { said } from "./said";

/**
 * Atlas, standing for an external agent, said it is answering (`set_working`, ADR 0281 §6) the message `asked`, whose
 * answer goes in the thread of `threadId`: the server's active-run list holds its wake, as on a reload. With `inThread`,
 * `asked` is a person's message in that thread mentioning Atlas; else `threadId` is the asked message itself.
 */
export function externalAnswering(s: FakeState, threadId: string, inThread = true) {
  const asked = inThread ? "x-asked" : threadId;
  if (inThread)
    s.messages.push(
      said("x-asked", { type: "person", id: "u-joao" }, "@atlas can you look at this one?", 2, {
        threadId,
        mentionedAgentIds: [ATLAS_ID],
      }),
    );
  s.activeRuns = {
    [ENG_ID]: [
      {
        runId: "x-wake",
        agentId: ATLAS_ID,
        channelId: ENG_ID,
        status: "running",
        threadId,
        triggerMessageId: asked,
        replyInThread: true,
        workingMs: 4000,
        pendingMessageIds: [],
        background: false,
        external: true,
      },
    ],
  };
  return s;
}
