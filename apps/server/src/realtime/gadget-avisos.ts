import { type Database, eq, schema } from "@agenteschat/db";
import {
  CHARM_NOTICE_EVENT,
  type CharmNoticeRow,
  charmEventOf,
  GADGET_FEATURE_FOCUS,
  GADGET_FEATURE_NOTICES,
  GADGET_FEATURE_PLACES,
  GADGET_FEATURE_VIEWS,
  type GadgetRow,
  gadgetPeers,
  MORNING_LATE_MS,
  morningCard,
  noticeFrame,
  personTimezone,
  prefsOf,
  recordCharmEvent,
  saveCharmPrefs,
  seeCharmNotice,
  takesNotice,
  waitingNotice,
  waitingNotices,
} from "@agenteschat/engine";
import type { Logger } from "../logger";

/**
 * The Charm's notices, focus, places and morning card on its socket (ADR 0322): the preferences it sends in `prefs`,
 * the notices it is sent (`notice`, at once and again on each connection until it says `notice.seen`), and what it
 * tells of its person's day (`event`: a place, the first screen of the day, which may bring the morning card).
 */

/** What this server takes of ADR 0322, said in `ready.features`. */
export const AVISOS_FEATURES = [GADGET_FEATURE_NOTICES, GADGET_FEATURE_FOCUS, GADGET_FEATURE_PLACES];

interface Avisos {
  gadget: GadgetRow;
  /** What its firmware said it knows (`hello.features`). */
  features: Set<string>;
  /** What its Ajustes take now (`gadgets.notices`, kept fresh by its `prefs`). */
  notices: string | null;
  morning: boolean;
  /** The notices this connection was sent: each goes once (the Charm also drops an id it holds). */
  sent: Set<string>;
}

export interface GadgetAvisosDeps<W> {
  db: Database;
  log: Logger;
  send: (ws: W, frame: Record<string, unknown>) => void;
}

export function createGadgetAvisos<W extends object>(deps: GadgetAvisosDeps<W>) {
  const { db, log, send } = deps;
  const sockets = new WeakMap<W, Avisos>();

  const sendNotice = (ws: W, s: Avisos, notice: CharmNoticeRow) => {
    if (s.sent.has(notice.id)) return;
    s.sent.add(notice.id);
    send(ws, noticeFrame(notice));
  };

  /** Every notice waiting for its person that this Charm takes. */
  const sendWaiting = async (ws: W, s: Avisos) => {
    if (!s.features.has(GADGET_FEATURE_NOTICES)) return;
    for (const n of await waitingNotices(db, s.gadget.orgId, s.gadget.userId, s.notices)) sendNotice(ws, s, n);
  };

  /** The morning card, from the person's right hand on this Charm. */
  const sendMorning = async (ws: W, s: Avisos, zone: string, now: Date) => {
    const peers = await gadgetPeers(db, s.gadget);
    const from = peers.find((p) => p.rightHand) ?? peers[0];
    if (!from) return;
    const [person] = await db
      .select({ name: schema.users.name })
      .from(schema.users)
      .where(eq(schema.users.id, s.gadget.userId));
    const card = await morningCard(db, {
      orgId: s.gadget.orgId,
      userId: s.gadget.userId,
      agentId: from.agentId,
      agentName: from.name,
      name: person?.name ?? "",
      zone,
      now,
    });
    send(ws, card);
    log.info("gadget morning card", { gadgetId: s.gadget.id, lines: card.lines.length });
  };

  return {
    /** The Charm said who it is and what it knows (`hello`): from here its frames of this kind are read. */
    hello(ws: W, gadget: GadgetRow, features: readonly string[]) {
      sockets.set(ws, {
        gadget,
        features: new Set(features),
        notices: gadget.notices,
        morning: gadget.morning,
        sent: new Set(),
      });
    },

    /** Whether this Charm keeps reminders that wait for a place (`places` in its `hello`). */
    takesPlaces(ws: W) {
      return sockets.get(ws)?.features.has(GADGET_FEATURE_PLACES) === true;
    },

    /** After `ready`: the notices that waited for it. */
    async connected(ws: W) {
      const s = sockets.get(ws);
      if (s) await sendWaiting(ws, s);
    },

    /** A user event of its person's: a new notice goes to it at once, when its Ajustes take it. */
    async onUserEvent(ws: W, event: Record<string, unknown>) {
      if (event.type !== CHARM_NOTICE_EVENT || typeof event.id !== "string") return;
      const s = sockets.get(ws);
      if (!s?.features.has(GADGET_FEATURE_NOTICES)) return;
      const notice = await waitingNotice(db, s.gadget.orgId, s.gadget.userId, event.id);
      if (notice && takesNotice(s.notices, notice.urgent)) sendNotice(ws, s, notice);
    },

    /** `prefs`: kept for when a notice is born with the Charm away; taking more now sends what waits. */
    async prefs(ws: W, frame: Record<string, unknown>) {
      const s = sockets.get(ws);
      const prefs = prefsOf(frame);
      if (!s || Object.keys(prefs).length === 0) return;
      const { row, noticesChanged } = await saveCharmPrefs(db, s.gadget.id, prefs);
      if (!row) return;
      s.notices = row.notices;
      s.morning = row.morning;
      if (noticesChanged) {
        log.info("gadget notices", { gadgetId: s.gadget.id, notices: row.notices });
        await sendWaiting(ws, s);
      }
    },

    /** `notice.seen`: the person saw it there (Ok), so it waits no more, for any of their Charms. */
    async noticeSeen(ws: W, frame: Record<string, unknown>) {
      const s = sockets.get(ws);
      // Its id is a uuid of ours: anything else names nothing here.
      if (!s || typeof frame.id !== "string" || !/^[0-9a-f-]{36}$/i.test(frame.id)) return;
      const seen = await seeCharmNotice(db, { orgId: s.gadget.orgId, userId: s.gadget.userId, id: frame.id });
      log.info("gadget notice seen", { gadgetId: s.gadget.id, found: seen });
    },

    /** `event`: a place it arrived at or left, or the first screen of the day (which may bring the morning card). */
    async event(ws: W, frame: Record<string, unknown>) {
      const s = sockets.get(ws);
      const now = new Date();
      const event = s ? charmEventOf(frame, now) : null;
      if (!s || !event) return;
      const zone = await personTimezone(db, s.gadget.orgId, s.gadget.userId);
      const { firstWake } = await recordCharmEvent(db, s.gadget, event, zone, now);
      log.info("gadget event", {
        gadgetId: s.gadget.id,
        kind: event.kind,
        ...(event.kind === "place" ? { place: event.place, arrived: event.arrived } : { firstWake }),
      });
      if (
        event.kind === "wake" &&
        firstWake &&
        s.morning &&
        s.features.has(GADGET_FEATURE_VIEWS) &&
        now.getTime() - event.at.getTime() <= MORNING_LATE_MS
      )
        await sendMorning(ws, s, zone, now);
    },
  };
}
