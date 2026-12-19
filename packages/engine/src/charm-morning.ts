import { and, type Database, desc, eq, gte, lte, schema } from "@agenteschat/db";
import { calendarRange } from "./calendar";
import { zonedParts, zonedTimeForward } from "./cron";
import { localDate } from "./rrule";
import { listWaiting } from "./waiting";

const { agentWorks, agents } = schema;

/**
 * The morning card (ADR 0322): what the person's Charm shows on the first screen of the day, when they turned
 * "Resumo ao acordar" on. Built from what the server already knows, with no model call, so it is quick and free: the
 * appointments left today (the calendar's own range), what waits on them (the inbox's "Esperando você", as the day's
 * card reads it) and the long work their agents finished overnight. It goes as ADR 0321's `view` card, in Portuguese
 * as the Charm's screens are, from their right hand.
 */

/** A card's lines, as ADR 0321 takes them: up to six, sixty characters each, an icon of its set. */
export const MORNING_CARD_LINES = 6;
export const MORNING_TEXT_MAX = 60;
/** A wake that reaches the server later than this gets no card: the morning went on without it. */
export const MORNING_LATE_MS = 2 * 3600_000;
/** The night the card looks back on starts at 20:00 the day before. */
const NIGHT_FROM_HOUR = 20;
const EVENTS_SHOWN = 3;
const WORKS_SHOWN = 2;

export type MorningIcon = "calendar" | "clock" | "check" | "alert" | "sun" | "rain" | "cloud" | "agent";
export interface MorningLine {
  icon?: MorningIcon;
  text: string;
}
export type MorningCard = {
  type: "view";
  id: string;
  kind: "card";
  agentId: string;
  agentName: string;
  title: string;
  lines: MorningLine[];
  footer: string;
};

/** Cut to `max` characters (not bytes), with an ellipsis when it was longer. */
function clip(text: string, max = MORNING_TEXT_MAX) {
  const one = [...text.replace(/\s+/g, " ").trim()];
  return one.length > max
    ? `${one
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`
    : one.join("");
}

const hourMinute = (at: Date, zone: string) => {
  const p = zonedParts(at, zone);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
};

/** Midnight that ends the local day of `at`, and 20:00 of the day before it. */
function dayBounds(at: Date, zone: string) {
  const p = zonedParts(at, zone);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  const before = new Date(Date.UTC(p.year, p.month - 1, p.day - 1));
  const at0 = (d: Date, h: number) =>
    zonedTimeForward(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), h, 0, zone) ?? at;
  return { end: at0(next, 0), night: at0(before, NIGHT_FROM_HOUR) };
}

/** "Terça-feira, 15 de dezembro": the day, as the card's footer says it. */
function dayWords(at: Date, zone: string) {
  const words = new Intl.DateTimeFormat("pt-BR", { timeZone: zone, weekday: "long", day: "numeric", month: "long" })
    .format(at)
    .replace(/\s+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The appointments left today: all-day ones first, then by time; the ones the person declined stay off. */
async function agendaLines(db: Database, p: MorningInput, end: Date): Promise<MorningLine[]> {
  const range = await calendarRange({ db }, p.userId, p.orgId, p.now.toISOString(), end.toISOString()).catch(
    () => null,
  );
  const today = localDate(p.now, p.zone);
  const events = (range?.events ?? [])
    .filter((e) => !e.rsvp.some((r) => r.type === "person" && r.id === p.userId && r.status === "declined"))
    .filter((e) => (e.allDay ? e.startDate !== null && e.startDate <= today : new Date(e.start) >= p.now))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start));
  if (!events.length) return [{ icon: "calendar", text: "Nenhum compromisso hoje" }];
  const shown = events.slice(0, EVENTS_SHOWN).map(
    (e): MorningLine => ({
      icon: "calendar",
      text: clip(`${e.allDay ? "Dia todo" : hourMinute(new Date(e.start), p.zone)} ${e.title}`),
    }),
  );
  const more = events.length - shown.length;
  if (more > 0) {
    const last = shown[shown.length - 1] as MorningLine;
    const tail = ` (+${more})`;
    last.text = `${clip(last.text, MORNING_TEXT_MAX - tail.length)}${tail}`;
  }
  return shown;
}

/** What waits on them: the one thing and who asks it, or how many. */
async function waitingLine(db: Database, p: MorningInput): Promise<MorningLine> {
  const waiting = await listWaiting({ db, now: () => p.now }, p.userId, p.orgId).catch(() => null);
  if (!waiting?.count) return { icon: "check", text: "Nada esperando você" };
  if (waiting.count > 1) return { icon: "alert", text: `${waiting.count} pedidos esperam você` };
  const only = waiting.items[0];
  const asker = only?.asker?.type === "agent" ? await agentName(db, p.orgId, only.asker.id) : null;
  return {
    icon: "alert",
    text: clip(asker ? `${asker} espera você: ${only?.question ?? ""}` : "1 pedido espera você"),
  };
}

const agentName = async (db: Database, orgId: string, agentId: string) => {
  const [row] = await db
    .select({ name: agents.name })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)));
  return row?.name ?? null;
};

/** The long work (ADR 0121) their agents finished for them since the night began. */
async function finishedLines(db: Database, p: MorningInput, night: Date): Promise<MorningLine[]> {
  const done = await db
    .select({ title: agentWorks.title, agent: agents.name })
    .from(agentWorks)
    .innerJoin(agents, eq(agents.id, agentWorks.agentId))
    .where(
      and(
        eq(agentWorks.orgId, p.orgId),
        eq(agentWorks.requestedByUserId, p.userId),
        eq(agentWorks.status, "done"),
        gte(agentWorks.finishedAt, night),
        lte(agentWorks.finishedAt, p.now),
      ),
    )
    .orderBy(desc(agentWorks.finishedAt))
    .limit(WORKS_SHOWN + 20);
  const lines = done
    .slice(0, WORKS_SHOWN)
    .map((w): MorningLine => ({ icon: "check", text: clip(`${w.agent} terminou: ${w.title}`) }));
  if (done.length > WORKS_SHOWN) {
    const more = done.length - WORKS_SHOWN + 1;
    lines[WORKS_SHOWN - 1] = { icon: "check", text: `E mais ${more} trabalhos terminados de noite` };
  }
  return lines;
}

export interface MorningInput {
  orgId: string;
  userId: string;
  /** Who the card comes from: the person's right hand on this Charm. */
  agentId: string;
  agentName: string;
  /** The person's name, for the greeting. */
  name: string;
  zone: string;
  now: Date;
}

/** The morning card for a person now, as the `view` frame a Charm draws. */
export async function morningCard(db: Database, p: MorningInput): Promise<MorningCard> {
  const { end, night } = dayBounds(p.now, p.zone);
  const [agenda, waiting, finished] = await Promise.all([
    agendaLines(db, p, end),
    waitingLine(db, p),
    finishedLines(db, p, night),
  ]);
  const first = p.name.trim().split(/\s+/)[0] ?? "";
  return {
    type: "view",
    id: `morning-${localDate(p.now, p.zone)}`,
    kind: "card",
    agentId: p.agentId,
    agentName: p.agentName,
    title: clip(first ? `Bom dia, ${first}` : "Bom dia", 24),
    lines: [...agenda, waiting, ...finished].slice(0, MORNING_CARD_LINES),
    footer: clip(dayWords(p.now, p.zone)),
  };
}
