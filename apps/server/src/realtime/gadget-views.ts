import type { PubSub, RealtimeEvent } from "@agenteschat/adapters";
import type { Database } from "@agenteschat/db";
import {
  applyCharmViewDone,
  CHARM_VIEW_CLOSE_EVENT,
  CHARM_VIEW_EVENT,
  charmViewDoneOf,
  charmViewFrame,
  charmViewReplyTopic,
  closedCharmViews,
  type GadgetRow,
  loadCharmView,
} from "@agenteschat/engine";

/** What this module needs of a gadget's session. */
export interface ViewsSession {
  gadget: GadgetRow | null;
  /** The firmware announced `views` in its hello: it shows, keeps and answers the agents' screens (ADR 0321). */
  views: boolean;
}

export interface GadgetViewsDeps<W, S> {
  db: Database;
  pubsub: PubSub;
  log: { info(msg: string, data?: object): void; warn(msg: string, data?: object): void };
  /** Writes a frame to the gadget's socket. */
  send: (ws: W, frame: Record<string, unknown>) => void;
  /** Posts what the person did on a screen as their note from this Charm, as the apps' notes go (`note`). */
  note: (ws: W, s: S, agentId: string, text: string) => Promise<void>;
}

/**
 * The agents' screens on one gadget's socket (ADR 0321): it shows the ones its person's topic says are for this Charm
 * and answers the delivery, closes the closed ones (as they close, and as the Charm connects), and turns what the
 * person did on one into a note for the agent.
 */
export function createGadgetViews<W, S extends ViewsSession>(deps: GadgetViewsDeps<W, S>) {
  const { db, pubsub, log, send } = deps;

  /** From the person's topic: a screen to show (on this Charm, or on all of theirs), or one closed. */
  const onUserEvent = async (ws: W, s: S, event: RealtimeEvent) => {
    const gadget = s.gadget;
    if (!gadget || typeof event.id !== "string") return;
    if (event.type === CHARM_VIEW_CLOSE_EVENT) {
      if (s.views) send(ws, { type: "view.close", id: event.id });
      return;
    }
    const requestId = event.requestId;
    if (event.type !== CHARM_VIEW_EVENT || typeof requestId !== "string") return;
    if (typeof event.gadgetId === "string" && event.gadgetId !== gadget.id) return;
    const answer = (shown: boolean) =>
      pubsub.publish(charmViewReplyTopic(requestId), { type: "charm.view.answer", gadgetId: gadget.id, shown });
    // A firmware without screens says so, and the agent tells its person to update it.
    if (!s.views) return answer(false);
    const found = await loadCharmView(db, gadget.orgId, gadget.userId, event.id);
    if (!found || found.row.closedAt) return;
    send(ws, charmViewFrame(found.row, found.agentName));
    log.info("gadget view", { gadgetId: gadget.id, kind: found.row.kind });
    await answer(true);
  };

  /**
   * `view.done`: what the person changed on a screen, on leaving it (or as the Charm is back online). Only what differs
   * from the kept screen becomes the note; the screen goes back to this Charm as the server now has it, and until one
   * with that id says the same the Charm keeps the person's choice.
   */
  const done = async (ws: W, s: S, frame: Record<string, unknown>) => {
    const gadget = s.gadget;
    if (!gadget || typeof frame.id !== "string") return;
    const applied = await applyCharmViewDone(db, {
      orgId: gadget.orgId,
      userId: gadget.userId,
      id: frame.id,
      done: charmViewDoneOf(frame),
    });
    if (!applied) {
      log.info("gadget view done for a screen not kept", { gadgetId: gadget.id });
      return;
    }
    send(ws, charmViewFrame(applied.row, applied.agentName));
    if (applied.note) await deps.note(ws, s, applied.row.agentId, applied.note);
  };

  /** As a Charm with screens connects: the ones closed while it was away leave it. */
  const hello = async (ws: W, s: S) => {
    const gadget = s.gadget;
    if (!gadget || !s.views) return;
    for (const id of await closedCharmViews(db, gadget.orgId, gadget.userId)) send(ws, { type: "view.close", id });
  };

  return { onUserEvent, done, hello };
}
