import type { PubSub } from "@agenteschat/adapters";
import type { Database } from "@agenteschat/db";
import { markChannelRead } from "./dms";
import { NotFoundError } from "./errors";
import { type GadgetRow, gadgetChannel } from "./gadgets";
import type { Judge } from "./judge";
import { surfaceWordsMeta } from "./message-origin";
import { postPersonMessage } from "./messages";
import type { Talker } from "./talker";

/** The most a note from one of the Charm's apps holds: a time with its laps, a line of what it was for. */
export const CHARM_NOTE_MAX = 500;

/**
 * A note one of the Charm's apps writes in the person's DM with an agent (ADR 0295, "Apps do Charm": the stopwatch's
 * "Anotar na conversa"): the person's own message from their Charm, as what they say there (`via` the Charm's, with
 * the app's name, origin `surface`, their own words), so the agent answers it as it answers what they say, and the
 * reply comes back to that Charm. Read up to it, as a voice clip from there is. The checks of who may talk to the agent
 * are the post's own.
 */
export async function postCharmNote(
  deps: { db: Database; pubsub: PubSub; judge?: Judge; talker?: Talker },
  gadget: GadgetRow,
  input: { agentId: string; app: string; text: string; via: Record<string, unknown> },
) {
  const { channelId } = await gadgetChannel(deps.db, gadget, input.agentId);
  const via: { forwarded?: unknown; [key: string]: unknown } = { ...input.via, app: input.app };
  const message = await postPersonMessage(deps, gadget.userId, gadget.orgId, channelId, {
    body: input.text,
    clientId: `gadget-${crypto.randomUUID()}`,
    origin: "surface",
    meta: { via, ...surfaceWordsMeta(via) },
  });
  await markChannelRead(
    deps.db,
    gadget.userId,
    gadget.orgId,
    channelId,
    new Date(message.createdAt),
    deps.pubsub,
  ).catch((error: unknown) => {
    if (!(error instanceof NotFoundError)) throw error;
  });
  return { channelId, message };
}
