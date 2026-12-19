import { and, type Database, eq, gte, lt, schema } from "@agenteschat/db";
import { type CharmPlace, isCharmPlace } from "./charm-prefs";
import { localDate } from "./rrule";

const { charmEvents } = schema;

/**
 * What a Charm tells about its person's day (ADR 0322), in `{type:"event", kind, at}`: arriving at or leaving a place
 * (`place`, `arrived`) and the first screen of the day (`wake`, `first: true`). The server keeps them 30 days; the
 * morning card is the only thing that reads them yet. Routines don't: their events are the workspace's (webhooks,
 * connectors), and one of a person's day needs its own trigger, picker and filter first.
 */

export type CharmEvent = { kind: "place"; place: CharmPlace; arrived: boolean; at: Date } | { kind: "wake"; at: Date };

/** How long events are kept. */
export const CHARM_EVENTS_KEPT_MS = 30 * 86_400_000;
/** A Charm's clock further ahead of the server's than this is wrong: its event is dated when it arrived. */
const CLOCK_AHEAD_MS = 5 * 60_000;

/**
 * The event a frame says, or null for one this server doesn't know (which it ignores, as the protocol says). `at` is
 * seconds since 1970 by the Charm's clock; 0, missing or impossible: when it arrived.
 */
export function charmEventOf(frame: Record<string, unknown>, now = new Date()): CharmEvent | null {
  const told = typeof frame.at === "number" && Number.isFinite(frame.at) && frame.at > 0 ? frame.at * 1000 : 0;
  const at =
    told && told <= now.getTime() + CLOCK_AHEAD_MS && told > now.getTime() - CHARM_EVENTS_KEPT_MS
      ? new Date(told)
      : now;
  if (frame.kind === "place" && isCharmPlace(frame.place) && typeof frame.arrived === "boolean")
    return { kind: "place", place: frame.place, arrived: frame.arrived, at };
  if (frame.kind === "wake" && frame.first === true) return { kind: "wake", at };
  return null;
}

/**
 * Keeps a Charm's event, and drops its events past `CHARM_EVENTS_KEPT_MS`. For a wake, whether it is the first of
 * that local day (`zone`) for this Charm: only that one gets the morning card.
 */
export async function recordCharmEvent(
  db: Database,
  gadget: { id: string; orgId: string; userId: string },
  event: CharmEvent,
  zone: string,
  now = new Date(),
): Promise<{ firstWake: boolean }> {
  return db.transaction(async (tx) => {
    let firstWake = false;
    if (event.kind === "wake") {
      // Two days back covers any time zone's day; the day itself is compared in the person's zone.
      const before = await tx
        .select({ at: charmEvents.at })
        .from(charmEvents)
        .where(
          and(
            eq(charmEvents.gadgetId, gadget.id),
            eq(charmEvents.kind, "wake"),
            gte(charmEvents.at, new Date(event.at.getTime() - 2 * 86_400_000)),
          ),
        );
      const day = localDate(event.at, zone);
      firstWake = !before.some((b) => localDate(b.at, zone) === day);
    }
    await tx.insert(charmEvents).values({
      orgId: gadget.orgId,
      userId: gadget.userId,
      gadgetId: gadget.id,
      kind: event.kind,
      place: event.kind === "place" ? event.place : null,
      arrived: event.kind === "place" ? event.arrived : null,
      at: event.at,
    });
    await tx
      .delete(charmEvents)
      .where(
        and(eq(charmEvents.gadgetId, gadget.id), lt(charmEvents.at, new Date(now.getTime() - CHARM_EVENTS_KEPT_MS))),
      );
    return { firstWake };
  });
}
