import { and, type Database, eq, isNull, schema } from "@agenteschat/db";

const { gadgets } = schema;

/**
 * What a person set on their Charm about being reached (ADR 0322): which agents' notices it takes, focus, the morning
 * card and the places its networks are. The Charm sends them in `prefs` (after `ready` and whenever one changes) and
 * the server keeps them on the gadget's row, because a notice can be born while the Charm is away.
 */

/** The firmware's and the server's words for what each knows (`hello.features`, `ready.features`). */
export const GADGET_FEATURE_NOTICES = "notices";
export const GADGET_FEATURE_FOCUS = "focus";
export const GADGET_FEATURE_PLACES = "places";

export const CHARM_NOTICE_PREFS = ["off", "urgent", "all"] as const;
export type CharmNoticePref = (typeof CHARM_NOTICE_PREFS)[number];
export const CHARM_PLACES = ["casa", "trabalho"] as const;
export type CharmPlace = (typeof CHARM_PLACES)[number];

export const isCharmPlace = (value: unknown): value is CharmPlace => CHARM_PLACES.includes(value as CharmPlace);

/** What a `prefs` frame says of these, the fields it says right; the rest stays as it was. */
export interface CharmPrefs {
  notices?: CharmNoticePref;
  focus?: boolean;
  morning?: boolean;
  places?: CharmPlace[];
}

export function prefsOf(frame: Record<string, unknown>): CharmPrefs {
  const prefs: CharmPrefs = {};
  if (CHARM_NOTICE_PREFS.includes(frame.notices as CharmNoticePref)) prefs.notices = frame.notices as CharmNoticePref;
  if (typeof frame.focus === "boolean") prefs.focus = frame.focus;
  if (typeof frame.morning === "boolean") prefs.morning = frame.morning;
  if (Array.isArray(frame.places)) prefs.places = CHARM_PLACES.filter((p) => (frame.places as unknown[]).includes(p));
  return prefs;
}

/** Whether a Charm whose Ajustes say `pref` takes a notice: "Todos" any, "Só urgentes" the urgent ones. */
export const takesNotice = (pref: string | null, urgent: boolean) => pref === "all" || (pref === "urgent" && urgent);

export type CharmPrefsRow = Pick<
  typeof gadgets.$inferSelect,
  "id" | "notices" | "focus" | "morning" | "places" | "lastSeenAt"
>;

/**
 * Keeps what changed of a Charm's preferences. Returns the row as it is now (null for a gadget that is gone) and
 * whether `notices` changed: a Charm that takes more now is sent what waits.
 */
export async function saveCharmPrefs(
  db: Database,
  gadgetId: string,
  prefs: CharmPrefs,
): Promise<{ row: CharmPrefsRow | null; noticesChanged: boolean }> {
  const columns = {
    id: gadgets.id,
    notices: gadgets.notices,
    focus: gadgets.focus,
    morning: gadgets.morning,
    places: gadgets.places,
    lastSeenAt: gadgets.lastSeenAt,
  };
  const [was] = await db
    .select(columns)
    .from(gadgets)
    .where(and(eq(gadgets.id, gadgetId), isNull(gadgets.deletedAt)));
  if (!was) return { row: null, noticesChanged: false };
  const next: Partial<CharmPrefsRow> = {};
  if (prefs.notices !== undefined && prefs.notices !== was.notices) next.notices = prefs.notices;
  if (prefs.focus !== undefined && prefs.focus !== was.focus) next.focus = prefs.focus;
  if (prefs.morning !== undefined && prefs.morning !== was.morning) next.morning = prefs.morning;
  if (prefs.places !== undefined && (was.places === null || prefs.places.join() !== was.places.join()))
    next.places = prefs.places;
  if (Object.keys(next).length === 0) return { row: was, noticesChanged: false };
  const [row] = await db.update(gadgets).set(next).where(eq(gadgets.id, gadgetId)).returning(columns);
  return { row: row ?? was, noticesChanged: next.notices !== undefined };
}
