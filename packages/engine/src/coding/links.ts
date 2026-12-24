import { redactCommon } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, schema, sql } from "@agenteschat/db";
import { reportsSteps } from "@agenteschat/providers/coding";
import { UUID } from "../authority";
import { requireChannelAccess } from "../channels";
import { ConflictError, ForbiddenError } from "../errors";
import { cutText } from "../format";
import { can } from "../organizations";
import { type CodingDeps, ownCodingConnections } from "./access";
import type { CodingMcpCall, CodingProvider, CodingSession } from "./provider";
import type { CodingLink } from "./steps";
import { t3Provider, t3Sessions } from "./t3";
import type { CodingAction } from "./tasks";
import { visibleCodingTask } from "./visibility";

const { agents, codingLinks: links, codingTasks: tasks, organizationMembers } = schema;

/** One of the person's own sessions, as the `@` menu lists it. */
export interface OwnCodingSession {
  connectionId: string;
  id: string;
  handle: string;
  title: string;
  project: string;
  state: CodingSession["state"];
  updatedAt: string;
}

const KEEP_MS = 10 * 60_000;
/** Project names, and the sessions just listed: picking one and sending the message asks the app nothing again. */
const projects = new Map<string, { until: number; names: Promise<Map<string, string>> }>();
const recent = new Map<string, { until: number; session: OwnCodingSession }>();
const keyOf = (connectionId: string, id: string) => `${connectionId}:${id}`;

function projectNames(connectionId: string, call: CodingMcpCall) {
  const now = Date.now();
  const known = projects.get(connectionId);
  if (known && known.until > now) return known.names;
  const names = t3Provider(call)
    .projects()
    .then((list) => new Map(list.map((p) => [p.id, p.repository?.replace(/^github\.com\//, "") ?? p.name])));
  projects.set(connectionId, { until: now + KEEP_MS, names });
  names.catch(() => projects.delete(connectionId));
  return names;
}

const clean = (text: string, limit: number) =>
  cutText(redactCommon(text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()), limit);

/** `@refactor-the-login`: words of the title, as a mention takes them (2 to 32 of `a-z0-9-`). */
export function sessionHandle(title: string) {
  const slug = title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const short =
    slug.length > 32 ? slug.slice(0, slug.lastIndexOf("-", 32) > 12 ? slug.lastIndexOf("-", 32) : 32) : slug;
  return short.length > 1 ? short.replace(/-+$/, "") : "t3-session";
}

/** The person's sessions in the app they connected. `connected` false: nothing to offer, and nothing to say. */
export async function ownCodingSessions(deps: CodingDeps, actorId: string, orgId: string, query: string) {
  const connections = await ownCodingConnections(deps, actorId, orgId);
  const lists = await Promise.all(
    connections.map(async ({ id: connectionId, call }) => {
      const [names, found] = await Promise.all([
        projectNames(connectionId, call).catch(() => new Map<string, string>()),
        t3Sessions(call, query.trim()).catch(() => []),
      ]);
      return found.map((s): OwnCodingSession => {
        const title = clean(s.title, 120) || "T3 Code";
        const project = clean(names.get(s.projectId) ?? "", 200);
        return {
          connectionId,
          id: s.id,
          handle: sessionHandle(title),
          title,
          project,
          state: s.state,
          updatedAt: s.updatedAt,
        };
      });
    }),
  );
  const now = Date.now();
  for (const [key, { until }] of recent) if (until < now) recent.delete(key);
  const urgency = { waiting: 0, working: 1 } as Record<string, number>;
  const sessions = lists
    .flat()
    .sort((a, b) => (urgency[a.state] ?? 2) - (urgency[b.state] ?? 2) || b.updatedAt.localeCompare(a.updatedAt));
  for (const session of sessions)
    recent.set(`${actorId}:${keyOf(session.connectionId, session.id)}`, { until: now + KEEP_MS, session });
  return { connected: connections.length > 0, sessions };
}

export interface CodingRefInput {
  handle: string;
  connectionId: string;
  sessionId: string;
}

/**
 * The sessions a message mentions, shown to its conversation: `meta.codingRefs`, handle → session. Only the person's
 * own, and never under the handle of someone here. One the conversation already has stays the same session.
 */
export async function linkCodingSessions(
  deps: CodingDeps,
  actorId: string,
  orgId: string,
  channelId: string,
  body: string,
  refs: readonly CodingRefInput[],
): Promise<Record<string, string>> {
  const { db } = deps;
  const named = refs
    .filter(({ handle }) => new RegExp(`(^|[^\\w@./])@${handle}(?![\\w@-])`, "i").test(body))
    .slice(0, 5);
  if (!named.length) return {};
  const { membership } = await requireChannelAccess(db, actorId, orgId, channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  const handles = named.map((ref) => ref.handle.toLowerCase());
  const taken = await takenHandles(db, orgId, handles);
  const linked: Record<string, string> = {};
  for (const ref of named) {
    const handle = ref.handle.toLowerCase();
    if (taken.has(handle)) continue;
    // The message matters more than its chip: without the app, `@name` stays the words it is.
    const id = await linkSession(deps, actorId, orgId, channelId, ref).catch(() => null);
    if (id) linked[handle] = id;
  }
  return linked;
}

async function takenHandles(db: Database, orgId: string, handles: string[]) {
  const [ofAgents, ofPeople] = await Promise.all([
    db
      .select({ handle: agents.handle })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), inArray(sql`lower(${agents.handle})`, handles))),
    db
      .select({ handle: organizationMembers.handle })
      .from(organizationMembers)
      .where(and(eq(organizationMembers.orgId, orgId), inArray(sql`lower(${organizationMembers.handle})`, handles))),
  ]);
  return new Set([...ofAgents, ...ofPeople].flatMap(({ handle }) => handle?.toLowerCase() ?? []));
}

async function linkSession(
  deps: CodingDeps,
  actorId: string,
  orgId: string,
  channelId: string,
  { connectionId, sessionId }: CodingRefInput,
) {
  const { db } = deps;
  const [connection] = await ownCodingConnections(deps, actorId, orgId, connectionId);
  if (!connection) throw new ForbiddenError();
  // An agent of this conversation started it: its task is already the session people know here.
  const [task] = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      and(
        eq(tasks.orgId, orgId),
        eq(tasks.channelId, channelId),
        eq(tasks.targetId, connectionId),
        sql`${tasks.session}->>'id' = ${sessionId}`,
        visibleCodingTask,
      ),
    )
    .limit(1);
  if (task) return task.id;
  const seen = recent.get(`${actorId}:${keyOf(connectionId, sessionId)}`)?.session;
  const session: CodingSession = seen
    ? { id: sessionId, state: seen.state }
    : await t3Provider(connection.call).read({ id: sessionId, state: "working" });
  const [row] = await db
    .insert(links)
    .values({
      orgId,
      channelId,
      connectionId,
      sharedBy: actorId,
      provider: connection.provider,
      remoteId: sessionId,
      title: seen?.title ?? "T3 Code",
      project: seen?.project ?? "",
      state: session.state,
      session,
      // Read in full the first time someone looks at it.
      updatedAt: new Date(0),
    })
    .onConflictDoUpdate({
      target: [links.orgId, links.channelId, links.connectionId, links.remoteId],
      set: { ...(seen && { title: seen.title, project: seen.project }) },
    })
    .returning({ id: links.id });
  return row?.id ?? null;
}

/** A linked session, for whoever is in the conversation it was mentioned in. */
export async function codingLinkFor(db: Database, actorId: string, orgId: string, id: string) {
  const link = UUID.test(id) ? await findCodingLink(db, orgId, id) : undefined;
  if (link) await requireChannelAccess(db, actorId, orgId, link.channelId);
  return link;
}

/** Whether this conversation has a session to read: only then do agents get the tool that reads one. */
export async function hasCodingSessions(db: Database, orgId: string, channelId: string) {
  const [linked, started] = await Promise.all([
    db
      .select({ id: links.id })
      .from(links)
      .where(and(eq(links.orgId, orgId), eq(links.channelId, channelId)))
      .limit(1),
    db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.orgId, orgId), eq(tasks.channelId, channelId)))
      .limit(1),
  ]);
  return linked.length + started.length > 0;
}

export async function findCodingLink(db: Database, orgId: string, id: string) {
  const [link] = await db
    .select()
    .from(links)
    .where(and(eq(links.orgId, orgId), eq(links.id, id)));
  return link;
}

/** Into the app as the person the session belongs to, while they are still in the conversation they showed it to. */
export async function linkProvider(deps: CodingDeps, link: CodingLink): Promise<CodingProvider> {
  const { membership } = await requireChannelAccess(deps.db, link.sharedBy, link.orgId, link.channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  const [connection] = await ownCodingConnections(deps, link.sharedBy, link.orgId, link.connectionId);
  if (!connection) throw new ForbiddenError();
  return t3Provider(connection.call);
}

const reading = new Map<string, Promise<unknown>>();
const every = (link: CodingLink) => (link.state === "working" ? 10_000 : 60_000);

/** Nobody polls a mentioned session: it is read when someone looks at it, once for everyone. */
export async function refreshCodingLink(deps: CodingDeps, link: CodingLink, now = false) {
  if (!now && Date.now() - link.updatedAt.getTime() < every(link)) return link;
  let read = reading.get(link.id);
  if (!read) {
    read = (async () => {
      const provider = await linkProvider(deps, link);
      await saveLink(deps.db, link, await provider.read(link.session));
    })()
      .catch(() =>
        // Shown as it was last seen, and tried again only when its time comes.
        deps.db.update(links).set({ state: "disconnected", updatedAt: new Date() }).where(eq(links.id, link.id)),
      )
      .finally(() => reading.delete(link.id));
    reading.set(link.id, read);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([read, new Promise((done) => (timer = setTimeout(done, 2500)))]);
  clearTimeout(timer);
  return (await findCodingLink(deps.db, link.orgId, link.id)) ?? link;
}

function saveLink(db: Database, link: CodingLink, session: CodingSession) {
  const text = session.text && cutText(redactCommon(session.text.replaceAll("\0", "").trim()), 8000);
  const kept = { ...session, ...(text && { text }) };
  return db
    .update(links)
    .set({ session: kept, state: session.state, updatedAt: new Date() })
    .where(and(eq(links.orgId, link.orgId), eq(links.id, link.id)))
    .returning();
}

/** In the shape of a task's card (`codingCard`): the apps draw both alike. Only its own person steers it. */
export function codingLinkCard(link: CodingLink, actorId: string) {
  const { session, state } = link;
  const text = session.text ?? null;
  return {
    id: link.id,
    kind: "link" as const,
    threadId: null,
    provider: link.provider,
    title: link.title,
    project: link.project,
    targetLabel: null,
    branch: session.branch ?? null,
    changes: null,
    state,
    waitingFor: state !== "waiting" ? null : text ? ("answer" as const) : ("app" as const),
    text,
    url: session.url ?? null,
    prUrl: session.prUrl ?? null,
    prState: link.prState,
    ci: link.ci,
    canControl: link.sharedBy === actorId,
    canMerge: false,
    startedAt: link.createdAt.toISOString(),
    tracksSteps: reportsSteps(link.provider),
    updatedAt: link.updatedAt.toISOString(),
  };
}

export async function controlCodingLink(deps: CodingDeps, actorId: string, link: CodingLink, input: CodingAction) {
  if (link.sharedBy !== actorId) throw new ForbiddenError();
  if (input.action === "refresh") return codingLinkCard(await refreshCodingLink(deps, link, true), actorId);
  const provider = await linkProvider(deps, link);
  let session: CodingSession;
  try {
    session =
      input.action === "send"
        ? await provider.send(link.session, input.prompt, Bun.randomUUIDv7())
        : await provider.stop(link.session);
  } catch {
    throw new ConflictError("The coding app did not confirm this change. Refresh before trying again");
  }
  const [saved] = await saveLink(deps.db, link, session);
  return codingLinkCard(saved ?? link, actorId);
}

/** `meta.codingRefs` of a message: the session each `@handle` meant when it was written. */
export function codingRefsOf(meta: unknown): Record<string, string> {
  const refs = (meta as { codingRefs?: unknown } | null | undefined)?.codingRefs;
  if (!refs || typeof refs !== "object" || Array.isArray(refs)) return {};
  return Object.fromEntries(
    Object.entries(refs).filter(
      (e): e is [string, string] => /^[a-z0-9-]{2,32}$/.test(e[0]) && UUID.test(String(e[1])),
    ),
  );
}

/** Under a message that mentions sessions, for the agent that reads it: which, and how to look. */
export function codingRefsLine(meta: unknown): string {
  const refs = Object.entries(codingRefsOf(meta)).map(([handle, id]) => `@${handle} (session ${id})`);
  if (!refs.length) return "";
  return `\n(coding sessions mentioned, not people: ${refs.join(", ")}. Read one with read_coding_session before you answer about it)`;
}
