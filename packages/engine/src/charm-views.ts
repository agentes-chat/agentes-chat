import { createHash, randomUUID } from "node:crypto";
import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, desc, eq, isNotNull, isNull, notInArray, schema, sql } from "@agenteschat/db";
import { CHARM_NOTE_MAX } from "./charm-notes";
import { personAgentDmKey } from "./dms";
import { publishUserEvent } from "./events";
import { charmPeer, charmReach, sentFromCharm } from "./gadget-reach";
import { GADGET_ONLINE_MS } from "./gadgets";
import { typedPersonBehindCall } from "./requester";
import type { ToolDefinition, ToolSource } from "./tools/types";

const { agents, channels, charmViews, gadgets, messages } = schema;

/**
 * Screens an agent shows on a person's Charm (ADR 0321): a list to check off, a card, a step-by-step or named timers,
 * kept on the Charm to look at while the hands are busy or there is no signal. The server keeps each one
 * (`charm_views`) because what the Charm sends back names items by id; what the person did comes back as one note of
 * theirs, from the Charm, with app `mural`.
 *
 * A screen goes to a Charm only on the Charm's way (ADR 0295): the person's last message in their DM with the agent
 * came from it, or they asked that agent to call them there.
 */

/** The user event that says a screen is to be shown (`id`, `requestId`, `gadgetId` or null for all their Charms). */
export const CHARM_VIEW_EVENT = "charm.view";
/** The user event that says a screen was closed: it leaves the person's Charms. */
export const CHARM_VIEW_CLOSE_EVENT = "charm.view.close";
/** The firmware and server feature (`hello.features`, `ready.features`) of screens. */
export const GADGET_FEATURE_VIEWS = "views";
export const CHARM_SHOW_TOOL = "charm_show";
/** The app a screen's notes come from (`meta.via.app`), as the Charm's menu names the screens' place. */
export const CHARM_VIEWS_APP = "mural";

export const CHARM_VIEW_KINDS = ["list", "card", "steps", "timers"] as const;
export type CharmViewKind = (typeof CHARM_VIEW_KINDS)[number];
/** The icons a card's line may have: the ones the Charm draws. */
export const CHARM_CARD_ICONS = ["calendar", "clock", "check", "alert", "sun", "rain", "cloud", "agent"] as const;
export type CharmCardIcon = (typeof CHARM_CARD_ICONS)[number];

/** What one screen holds, in characters, as the Charm's screen and its flash take it (ADR 0321 §1). */
export const CHARM_VIEW_LIMITS = {
  title: 40,
  items: 30,
  itemText: 60,
  lines: 6,
  lineText: 60,
  footer: 60,
  steps: 20,
  stepText: 160,
  timers: 4,
  label: 24,
  /** A step's timer and a named timer: up to a day. */
  seconds: 86_400,
  /** The UTF-8 bytes of all of a screen's texts: within this the Charm always keeps it (6 KB for its 3 screens). */
  bytes: 5_000,
} as const;
const L = CHARM_VIEW_LIMITS;

/** How many screens the server keeps per person, newest first: far more than the 3 a Charm keeps. */
export const CHARM_VIEWS_KEPT = 20;
/** How long `deliverCharmView` waits for the replicas holding the person's Charms to answer. */
export const CHARM_VIEW_WAIT_MS = 3000;

export interface CharmListItem {
  id: string;
  text: string;
  done: boolean;
}
export interface CharmCardLine {
  icon?: CharmCardIcon;
  text: string;
}
export interface CharmStep {
  text: string;
  timer_s?: number;
}
export interface CharmTimer {
  id: string;
  label: string;
  seconds: number;
}

/** A screen as its frame carries it. `current` of steps may equal their count: the person finished them. */
export type CharmView = { title: string } & (
  | { kind: "list"; items: CharmListItem[]; check: boolean }
  | { kind: "card"; lines: CharmCardLine[]; footer?: string }
  | { kind: "steps"; steps: CharmStep[]; current: number }
  | { kind: "timers"; timers: CharmTimer[] }
);

export type CharmViewRow = typeof charmViews.$inferSelect;

/** The screen a row keeps: its kind and title, and the rest of its frame (`body`), written only by this module. */
export const viewOf = (row: Pick<CharmViewRow, "kind" | "title" | "body">) =>
  ({ ...row.body, kind: row.kind, title: row.title }) as CharmView;

/** What the row keeps of a screen besides its kind and title. */
function bodyOf(view: CharmView): Record<string, unknown> {
  const { kind: _kind, title: _title, ...body } = view;
  return body;
}

/** The frame a Charm shows a screen by (`view`): one with an id it holds replaces that screen. */
export const charmViewFrame = (row: CharmViewRow, agentName: string) => ({
  ...viewOf(row),
  type: "view" as const,
  id: row.id,
  agentId: row.agentId,
  agentName,
});

const clean = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
const chars = (text: string) => [...text].length;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isSeconds = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= L.seconds;

/**
 * A short id for an item or a timer, from its text: the same item keeps its id when the agent sends the list again,
 * so what the person checked stays checked. A repeated text gets `-2`, `-3`.
 */
function textId(text: string, taken: Set<string>) {
  const hash = createHash("sha256").update(text.toLowerCase()).digest();
  const base = (hash.readUInt32BE(0) >>> 1).toString(36);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/** Checks a text field and says what is wrong with it, or null. */
function textProblem(text: string, where: string, max: number) {
  if (!text) return `${where} needs its text.`;
  if (chars(text) > max) return `${where} has ${chars(text)} characters: up to ${max} fit the Charm's screen.`;
  return null;
}

/**
 * The screen the agent asked for, checked against what the Charm takes, or what is wrong with it in words the agent
 * can act on. `before`: the screen it replaces, whose checks and step stay where the agent says nothing of them.
 */
export function normalizeCharmView(
  input: Record<string, unknown>,
  before?: CharmView | null,
): { view: CharmView } | { error: string } {
  const kind = CHARM_VIEW_KINDS.find((k) => k === input.kind);
  if (!kind) return { error: `kind is one of ${CHARM_VIEW_KINDS.join(", ")}.` };
  const title = clean(input.title);
  const titleProblem = textProblem(title, "title", L.title);
  if (titleProblem) return { error: titleProblem };
  const texts = [title];
  let view: CharmView;
  if (kind === "list") {
    const raw = input.items;
    if (!Array.isArray(raw) || !raw.length) return { error: "A list needs items: [{text, done?}]." };
    if (raw.length > L.items) return { error: `A list holds up to ${L.items} items on the Charm, not ${raw.length}.` };
    const had = new Map(before?.kind === "list" ? before.items.map((i) => [i.id, i.done]) : []);
    const taken = new Set<string>();
    const items: CharmListItem[] = [];
    for (const [n, item] of raw.entries()) {
      const text = clean(isObject(item) ? item.text : null);
      const problem = textProblem(text, `items[${n}]`, L.itemText);
      if (problem) return { error: problem };
      const id = textId(text, taken);
      const done = isObject(item) && typeof item.done === "boolean" ? item.done : (had.get(id) ?? false);
      items.push({ id, text, done });
      texts.push(text);
    }
    view = { kind, title, items, check: input.check !== false };
  } else if (kind === "card") {
    const raw = input.lines;
    if (!Array.isArray(raw) || !raw.length) return { error: "A card needs lines: [{icon?, text}]." };
    if (raw.length > L.lines) return { error: `A card holds up to ${L.lines} lines, not ${raw.length}.` };
    const lines: CharmCardLine[] = [];
    for (const [n, line] of raw.entries()) {
      const text = clean(isObject(line) ? line.text : null);
      const problem = textProblem(text, `lines[${n}]`, L.lineText);
      if (problem) return { error: problem };
      const iconValue = isObject(line) ? line.icon : undefined;
      const icon = CHARM_CARD_ICONS.find((i) => i === iconValue);
      if (iconValue !== undefined && !icon)
        return { error: `lines[${n}].icon is one of ${CHARM_CARD_ICONS.join(", ")}, or left out.` };
      lines.push(icon ? { icon, text } : { text });
      texts.push(text);
    }
    const footer = clean(input.footer);
    if (input.footer !== undefined) {
      const problem = textProblem(footer, "footer", L.footer);
      if (problem) return { error: problem };
      texts.push(footer);
    }
    view = footer ? { kind, title, lines, footer } : { kind, title, lines };
  } else if (kind === "steps") {
    const raw = input.steps;
    if (!Array.isArray(raw) || !raw.length) return { error: "A step-by-step needs steps: [{text, timer_s?}]." };
    if (raw.length > L.steps) return { error: `A step-by-step holds up to ${L.steps} steps, not ${raw.length}.` };
    const steps: CharmStep[] = [];
    for (const [n, step] of raw.entries()) {
      const text = clean(isObject(step) ? step.text : null);
      const problem = textProblem(text, `steps[${n}]`, L.stepText);
      if (problem) return { error: problem };
      const timer = isObject(step) ? step.timer_s : undefined;
      if (timer !== undefined && !isSeconds(timer))
        return { error: `steps[${n}].timer_s is whole seconds, from 1 to ${L.seconds}.` };
      steps.push(timer === undefined ? { text } : { text, timer_s: timer });
      texts.push(text);
    }
    let current = before?.kind === "steps" ? Math.min(before.current, steps.length) : 0;
    if (input.current !== undefined) {
      if (typeof input.current !== "number" || !Number.isInteger(input.current))
        return { error: "current is the step to start at: 0 is the first." };
      if (input.current < 0 || input.current >= steps.length)
        return { error: `current is from 0 to ${steps.length - 1} (the steps' places, 0 the first).` };
      current = input.current;
    }
    view = { kind, title, steps, current };
  } else {
    const raw = input.timers;
    if (!Array.isArray(raw) || !raw.length) return { error: "Timers need timers: [{label, seconds}]." };
    if (raw.length > L.timers) return { error: `The Charm runs up to ${L.timers} timers at once, not ${raw.length}.` };
    const taken = new Set<string>();
    const timers: CharmTimer[] = [];
    for (const [n, timer] of raw.entries()) {
      const label = clean(isObject(timer) ? timer.label : null);
      const problem = textProblem(label, `timers[${n}].label`, L.label);
      if (problem) return { error: problem };
      const seconds = isObject(timer) ? timer.seconds : undefined;
      if (!isSeconds(seconds)) return { error: `timers[${n}].seconds is whole seconds, from 1 to ${L.seconds}.` };
      timers.push({ id: textId(label, taken), label, seconds });
      texts.push(label);
    }
    view = { kind, title, timers };
  }
  const bytes = texts.reduce((sum, text) => sum + Buffer.byteLength(text), 0);
  if (bytes > L.bytes)
    return { error: `The texts take ${bytes} bytes and the Charm keeps up to ${L.bytes} per screen: shorten them.` };
  return { view };
}

/** A screen of this agent's for this person, by id, or else its open one of the same kind and title. */
export async function findCharmView(
  db: Database,
  p: { orgId: string; userId: string; agentId: string; id?: string; kind: CharmViewKind; title: string },
): Promise<CharmViewRow | null> {
  const mine = and(eq(charmViews.orgId, p.orgId), eq(charmViews.userId, p.userId), eq(charmViews.agentId, p.agentId));
  const [row] = p.id
    ? await db
        .select()
        .from(charmViews)
        .where(and(mine, eq(charmViews.id, p.id)))
    : await db
        .select()
        .from(charmViews)
        .where(
          and(
            mine,
            eq(charmViews.kind, p.kind),
            isNull(charmViews.closedAt),
            sql`lower(${charmViews.title}) = lower(${p.title})`,
          ),
        )
        .orderBy(desc(charmViews.updatedAt))
        .limit(1);
  return row ?? null;
}

/**
 * Keeps a screen: replaces `replace` (opened again, if it was closed) or adds a new one, and lets the person's oldest
 * go past the newest `CHARM_VIEWS_KEPT`.
 */
export async function saveCharmView(
  db: Database,
  p: { orgId: string; userId: string; agentId: string; view: CharmView; replace?: string | null; now?: Date },
): Promise<CharmViewRow> {
  const now = p.now ?? new Date();
  const fields = { kind: p.view.kind, title: p.view.title, body: bodyOf(p.view), closedAt: null, updatedAt: now };
  return db.transaction(async (tx) => {
    if (p.replace) {
      const [row] = await tx.update(charmViews).set(fields).where(eq(charmViews.id, p.replace)).returning();
      if (row) return row;
    }
    const [row] = await tx
      .insert(charmViews)
      .values({ ...fields, orgId: p.orgId, userId: p.userId, agentId: p.agentId, createdAt: now })
      .returning();
    if (!row) throw new Error("charm view not saved");
    const person = and(eq(charmViews.orgId, p.orgId), eq(charmViews.userId, p.userId));
    const kept = await tx
      .select({ id: charmViews.id })
      .from(charmViews)
      .where(person)
      .orderBy(desc(charmViews.updatedAt), desc(charmViews.id))
      .limit(CHARM_VIEWS_KEPT);
    await tx.delete(charmViews).where(
      and(
        person,
        notInArray(
          charmViews.id,
          kept.map((k) => k.id),
        ),
      ),
    );
    return row;
  });
}

/** A screen of this person's with the name of the agent that showed it, or null. */
export async function loadCharmView(db: Database, orgId: string, userId: string, id: string) {
  const [found] = await db
    .select({ row: charmViews, agentName: agents.name })
    .from(charmViews)
    .innerJoin(agents, eq(agents.id, charmViews.agentId))
    .where(and(eq(charmViews.id, id), eq(charmViews.orgId, orgId), eq(charmViews.userId, userId)));
  return found ?? null;
}

/** The person's closed screens still kept: a Charm that was off hears them closed when it connects. */
export async function closedCharmViews(db: Database, orgId: string, userId: string): Promise<string[]> {
  const rows = await db
    .select({ id: charmViews.id })
    .from(charmViews)
    .where(and(eq(charmViews.orgId, orgId), eq(charmViews.userId, userId), isNotNull(charmViews.closedAt)));
  return rows.map((r) => r.id);
}

/**
 * Where a screen from this agent may go now (ADR 0295): to all the person's Charms while they asked it to call them
 * there, else to the Charm their last message in their DM with it came from. Null: neither, so not on the Charm.
 */
export async function charmViewTarget(
  db: Database,
  pubsub: PubSub | undefined,
  p: { orgId: string; userId: string; agentId: string },
): Promise<{ gadgetId: string | null } | null> {
  if (await charmReach(db, p.orgId, p.userId, p.agentId, pubsub)) return { gadgetId: null };
  const [dm] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.orgId, p.orgId), eq(channels.dmKey, personAgentDmKey(p.userId, p.agentId))));
  if (!dm) return null;
  const [last] = await db
    .select({ meta: messages.meta })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, p.orgId),
        eq(messages.channelId, dm.id),
        eq(messages.authorUserId, p.userId),
        isNull(messages.deletedAt),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const meta = last?.meta as Record<string, unknown> | null | undefined;
  const via = meta?.via as { gadgetId?: unknown } | undefined;
  return sentFromCharm(meta) && typeof via?.gadgetId === "string" ? { gadgetId: via.gadgetId } : null;
}

/** Where the replicas holding the person's Charms answer one delivery. */
export const charmViewReplyTopic = (requestId: string) => `charm-view-reply:${requestId}`;

/** Which Charms showed a screen, and which run a firmware without screens (`views`). */
export interface CharmViewDelivery {
  shown: string[];
  outdated: string[];
}

/**
 * Sends a kept screen to the person's Charms (`gadgetId`: only that one): the replica holding each socket sends the
 * frame and answers. Waits for every connected Charm targeted, a first one that showed it, or `CHARM_VIEW_WAIT_MS`.
 */
export async function deliverCharmView(
  deps: { db: Database; pubsub?: PubSub; waitMs?: number; now?: Date },
  p: { orgId: string; userId: string; id: string; gadgetId: string | null },
): Promise<CharmViewDelivery> {
  const result: CharmViewDelivery = { shown: [], outdated: [] };
  const pubsub = deps.pubsub;
  if (!pubsub) return result;
  const now = (deps.now ?? new Date()).getTime();
  const charms = await deps.db
    .select({ id: gadgets.id, lastSeenAt: gadgets.lastSeenAt })
    .from(gadgets)
    .where(
      and(
        eq(gadgets.orgId, p.orgId),
        eq(gadgets.userId, p.userId),
        isNull(gadgets.deletedAt),
        p.gadgetId ? eq(gadgets.id, p.gadgetId) : undefined,
      ),
    );
  const connected = charms.filter((g) => g.lastSeenAt && now - g.lastSeenAt.getTime() < GADGET_ONLINE_MS).length;
  if (!connected) return result;
  const requestId = randomUUID();
  return new Promise<CharmViewDelivery>((resolve) => {
    let settled = false;
    const end = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      off();
      resolve(result);
    };
    const off = pubsub.subscribe(charmViewReplyTopic(requestId), (event) => {
      if (typeof event.gadgetId !== "string") return;
      if (event.shown === true) result.shown.push(event.gadgetId);
      else result.outdated.push(event.gadgetId);
      if (event.shown === true || result.outdated.length >= connected) end();
    });
    const timer = setTimeout(end, deps.waitMs ?? CHARM_VIEW_WAIT_MS);
    void publishUserEvent(pubsub, p.orgId, p.userId, {
      type: CHARM_VIEW_EVENT,
      id: p.id,
      requestId,
      gadgetId: p.gadgetId,
    });
  });
}

/**
 * Shows a screen on the person's Charms from the server's own work, outside the channel rule's check: a summary they
 * turned on themselves, sent to the Charm that asked for it. Replaces the agent's open screen of the same kind and
 * title. The screen is kept only if a Charm showed it.
 */
export async function showCharmView(
  deps: { db: Database; pubsub?: PubSub; waitMs?: number },
  p: { orgId: string; userId: string; agentId: string; gadgetId: string | null; view: CharmView },
): Promise<{ row: CharmViewRow; delivery: CharmViewDelivery } | { row: null; delivery: CharmViewDelivery }> {
  const before = await findCharmView(deps.db, { ...p, kind: p.view.kind, title: p.view.title });
  const row = await saveCharmView(deps.db, { ...p, replace: before?.id });
  const delivery = await deliverCharmView(deps, { ...p, id: row.id });
  if (delivery.shown.length || before) return { row, delivery };
  await deps.db.delete(charmViews).where(eq(charmViews.id, row.id));
  return { row: null, delivery };
}

/** What the person changed on a screen, as the Charm sends it (`view.done`): absolute values, so a repeat is idle. */
export interface CharmViewDone {
  changes: { item: string; done: boolean }[];
  /** Steps: the one they left at; their count when they finished. */
  step: number | null;
}

/** The `view.done` a frame carries, with what it may hold and nothing else. */
export function charmViewDoneOf(frame: Record<string, unknown>): CharmViewDone {
  const raw = Array.isArray(frame.changes) ? frame.changes.slice(0, L.items) : [];
  const changes = raw.flatMap((c) =>
    isObject(c) && typeof c.item === "string" && typeof c.done === "boolean" ? [{ item: c.item, done: c.done }] : [],
  );
  const step =
    typeof frame.step === "number" && Number.isInteger(frame.step) && frame.step >= 0 && frame.step <= L.steps
      ? frame.step
      : null;
  return { changes, step };
}

/** "café, leite e mais 3": the first `take` texts, and how many more there are. */
function joined(texts: string[], take: number) {
  const shown = texts.slice(0, take).join(", ");
  return take < texts.length ? `${shown} e mais ${texts.length - take}` : shown;
}

/** The note for checks on a list, in the person's words: what they checked, what they unchecked, all of it done. */
export function listNote(title: string, checked: string[], unchecked: string[], all: boolean) {
  const build = (take: number) => {
    const marked = checked.map((t) => `${t} ✓`);
    let text = checked.length
      ? `Marquei no Charm, em «${title}»: ${joined(marked, take)}.`
      : `Desmarquei no Charm, em «${title}»: ${joined(unchecked, take)}.`;
    if (checked.length && unchecked.length) text += ` Desmarquei: ${joined(unchecked, take)}.`;
    if (all) text += " Tudo marcado.";
    return text;
  };
  for (let take = Math.max(checked.length, unchecked.length); take > 1; take--) {
    const text = build(take);
    if (chars(text) <= CHARM_NOTE_MAX) return text;
  }
  return build(1);
}

/** The note for where they left a step-by-step, in the person's words. */
export function stepsNote(title: string, steps: CharmStep[], step: number) {
  if (step >= steps.length) return `Terminei no Charm: «${title}» (${steps.length} passos).`;
  const text = steps[step]?.text ?? "";
  const shown = chars(text) > 120 ? `${[...text].slice(0, 119).join("")}…` : text;
  return `Parei no passo ${step + 1} de ${steps.length} de «${title}», no Charm: ${shown}`;
}

/**
 * Applies what the person did on a screen to the kept row: only what differs from it, in one transaction. Returns the
 * row as it is now with the agent's name, and the note for the agent when something changed (null otherwise: a
 * repeat, a list to read, a card, timers). Null when the screen isn't this person's (or no longer kept).
 */
export async function applyCharmViewDone(
  db: Database,
  p: { orgId: string; userId: string; id: string; done: CharmViewDone; now?: Date },
): Promise<{ row: CharmViewRow; agentName: string; note: string | null } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(charmViews)
      .where(and(eq(charmViews.id, p.id), eq(charmViews.orgId, p.orgId), eq(charmViews.userId, p.userId)))
      .for("update");
    if (!row) return null;
    const view = viewOf(row);
    let next: CharmView | null = null;
    let note: string | null = null;
    if (view.kind === "list" && view.check) {
      const asked = new Map(p.done.changes.map((c) => [c.item, c.done]));
      const checked: string[] = [];
      const unchecked: string[] = [];
      const items = view.items.map((item) => {
        const done = asked.get(item.id);
        if (done === undefined || done === item.done) return item;
        (done ? checked : unchecked).push(item.text);
        return { ...item, done };
      });
      if (checked.length || unchecked.length) {
        next = { ...view, items };
        note = listNote(
          view.title,
          checked,
          unchecked,
          items.every((i) => i.done),
        );
      }
    } else if (view.kind === "steps" && p.done.step !== null) {
      const step = Math.min(p.done.step, view.steps.length);
      if (step !== view.current) {
        next = { ...view, current: step };
        note = stepsNote(view.title, view.steps, step);
      }
    }
    let now = row;
    if (next) {
      const [updated] = await tx
        .update(charmViews)
        .set({ body: bodyOf(next), updatedAt: p.now ?? new Date() })
        .where(eq(charmViews.id, row.id))
        .returning();
      if (updated) now = updated;
    }
    const [agent] = await tx.select({ name: agents.name }).from(agents).where(eq(agents.id, row.agentId));
    return { row: now, agentName: agent?.name ?? "", note };
  });
}

/** One line of what a screen holds, for the agent: "list, 12 items (3 checked)". */
function viewSummary(view: CharmView) {
  if (view.kind === "list") {
    const done = view.items.filter((i) => i.done).length;
    return `list, ${view.items.length} items${view.check ? ` (${done} checked)` : ", to read"}`;
  }
  if (view.kind === "card") return `card, ${view.lines.length} lines`;
  if (view.kind === "steps") return `step-by-step, ${view.steps.length} steps, at step ${view.current + 1}`;
  return `${view.timers.length} timer${view.timers.length === 1 ? "" : "s"}`;
}

/** What the agent is told comes next for each kind, once the screen is on the Charm. */
const AFTER_SHOWN: Record<CharmViewKind, string> = {
  list: "When they leave the list after checking items off, what they checked comes back to you as their message from the Charm.",
  card: "",
  steps:
    "They move through the steps by swiping (shaking too, on Charms that feel it); when they leave or finish, where they stopped comes back to you as their message.",
  timers: "The timers started now; each rings on the Charm with its name, and turning the Charm face down silences it.",
};

const NOT_ON_CHARM =
  "Not on the Charm's way: their last message to you did not come from their Charm, and they did not ask you to call them on it. Show it where they asked (a block or a message here), or ask if they want it on the Charm.";

/**
 * `charm_show`: the agent puts a screen on the person's Charm, replaces it or takes it off. Listed only for a person
 * with a Charm this agent may talk to them on.
 */
export function createCharmShowToolSource(deps: { pubsub?: PubSub; waitMs?: number } = {}): ToolSource {
  const itemSchema = (properties: Record<string, unknown>, required: string[]) => ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  });
  const tool: ToolDefinition = {
    name: CHARM_SHOW_TOOL,
    description:
      "A screen on the person's Charm (their voice gadget; 'Charm', 'gadget', 'aparelho' name it) that stays there to look at with busy hands or no signal: a list to check off (the market), a card of a few lines, a step-by-step (a recipe, a workout) or named timers ('timer de 4 minutos pro arroz'). Use it when they ask to see one of these, or ask for something that is one (a shopping list, a recipe, a timer), while talking to you from their Charm (then it goes to that Charm, without asking which device) or while they asked you to call them on it. The Charm keeps its last 3 screens in its Mural, readable without Wi-Fi. What they check off, or how far they got, comes back to you as their message from the Charm. Showing again with the same kind and title (or the id) replaces the screen, keeping what they checked; close with the id takes it off. Texts in their language, short.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: [...CHARM_VIEW_KINDS] },
        title: {
          type: "string",
          description: `What it is, up to ${L.title} characters ('Mercado', 'Treino de pernas', 'Bolo de cenoura').`,
        },
        items: {
          type: "array",
          maxItems: L.items,
          items: itemSchema({ text: { type: "string" }, done: { type: "boolean" } }, ["text"]),
          description: `list: up to ${L.items} items of up to ${L.itemText} characters. done: checked; left out, an item keeps what they checked.`,
        },
        check: { type: "boolean", description: "list: false for a list to read, without checking off." },
        lines: {
          type: "array",
          maxItems: L.lines,
          items: itemSchema({ icon: { type: "string", enum: [...CHARM_CARD_ICONS] }, text: { type: "string" } }, [
            "text",
          ]),
          description: `card: up to ${L.lines} lines of up to ${L.lineText} characters ('09:00 1:1 com Ana'), each with an optional icon.`,
        },
        footer: { type: "string", description: `card: one line under them, up to ${L.footer} characters.` },
        steps: {
          type: "array",
          maxItems: L.steps,
          items: itemSchema(
            { text: { type: "string" }, timer_s: { type: "integer", minimum: 1, maximum: L.seconds } },
            ["text"],
          ),
          description: `steps: up to ${L.steps} steps of up to ${L.stepText} characters; timer_s for a step that takes a set time (the Charm offers to start it).`,
        },
        current: { type: "integer", minimum: 0, description: "steps: the step to start at (0 is the first)." },
        timers: {
          type: "array",
          maxItems: L.timers,
          items: itemSchema(
            { label: { type: "string" }, seconds: { type: "integer", minimum: 1, maximum: L.seconds } },
            ["label", "seconds"],
          ),
          description: `timers: up to ${L.timers}, each a name of up to ${L.label} characters ('Arroz') and its seconds.`,
        },
        id: { type: "string", description: "A screen you showed (the id you were given), to replace it or close it." },
        close: { type: "boolean", description: "true, with id: take that screen off their Charm." },
      },
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.close === true ? "Close a Charm screen" : "Show on the Charm" }),
    async execute(input, ctx) {
      const person = await typedPersonBehindCall(ctx);
      if (!person)
        return { content: "Only the person, in their own words, can ask for a screen on their Charm.", isError: true };
      if (!(await charmPeer(ctx.db, ctx.orgId, person, ctx.agentId)))
        return { content: "This person has no Charm you can talk to them on.", isError: true };
      const id = typeof input.id === "string" && input.id ? input.id : undefined;
      const mine = and(
        eq(charmViews.orgId, ctx.orgId),
        eq(charmViews.userId, person),
        eq(charmViews.agentId, ctx.agentId),
      );
      if (input.close === true) {
        // Taking its own screen off sends nothing new to the Charm: it may come from anywhere.
        if (!id) return { content: "close needs the screen's id, from when you showed it.", isError: true };
        const now = new Date();
        const [row] = await ctx.db
          .update(charmViews)
          .set({ closedAt: now, updatedAt: now })
          .where(and(mine, eq(charmViews.id, id), isNull(charmViews.closedAt)))
          .returning();
        if (!row) return { content: "No open screen of yours with that id on their Charm.", isError: true };
        await publishUserEvent(deps.pubsub, ctx.orgId, person, { type: CHARM_VIEW_CLOSE_EVENT, id: row.id });
        return { content: `Closed: «${row.title}» leaves their Charm (now, or when it connects again).` };
      }
      const target = await charmViewTarget(ctx.db, deps.pubsub, {
        orgId: ctx.orgId,
        userId: person,
        agentId: ctx.agentId,
      });
      if (!target) return { content: NOT_ON_CHARM, isError: true };
      const kind = CHARM_VIEW_KINDS.find((k) => k === input.kind);
      if (!kind) return { content: `kind is one of ${CHARM_VIEW_KINDS.join(", ")}.`, isError: true };
      const before = await findCharmView(ctx.db, {
        orgId: ctx.orgId,
        userId: person,
        agentId: ctx.agentId,
        id,
        kind,
        title: clean(input.title),
      });
      if (id && !before)
        return {
          content: "No screen of yours with that id on their Charm (it may have gone): show it again without id.",
          isError: true,
        };
      const checked = normalizeCharmView(input, before ? viewOf(before) : null);
      if ("error" in checked) return { content: checked.error, isError: true };
      const row = await saveCharmView(ctx.db, {
        orgId: ctx.orgId,
        userId: person,
        agentId: ctx.agentId,
        view: checked.view,
        replace: before?.id,
      });
      const delivery = await deliverCharmView(
        { db: ctx.db, pubsub: deps.pubsub, waitMs: deps.waitMs },
        { orgId: ctx.orgId, userId: person, id: row.id, gadgetId: target.gadgetId },
      );
      if (!delivery.shown.length) {
        if (!before) await ctx.db.delete(charmViews).where(eq(charmViews.id, row.id));
        return {
          content: delivery.outdated.length
            ? "Not shown: their Charm runs a firmware without screens. Tell them to update it (on the Charm: menu › Atualizar) and ask again after."
            : "Not shown: no Charm of theirs answered (it is off, asleep without Wi-Fi, or out of reach). Tell them so, or give it to them here.",
          isError: true,
        };
      }
      const view = viewOf(row);
      const after = AFTER_SHOWN[view.kind];
      return {
        content: `${before ? "Updated" : "Shown"} on their Charm: «${view.title}» (${viewSummary(view)}), id ${row.id}. It stays in the Charm's Mural, readable without Wi-Fi.${after ? ` ${after}` : ""} Tell them in a few words.`,
      };
    },
  };
  return {
    name: "charm-show",
    tools: async (ctx) => {
      const person = await typedPersonBehindCall(ctx).catch(() => null);
      return person && (await charmPeer(ctx.db, ctx.orgId, person, ctx.agentId)) ? [tool] : [];
    },
  };
}
