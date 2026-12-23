import { and, type Database, eq, inArray, schema, sql } from "@agenteschat/db";
import { filePath, messagePath } from "@agenteschat/tokens/message-links";
import { personAgentDmKey } from "../dms";
import { cutText } from "../format";
import { replyExcerpt } from "../messages";
import { describeHits, type SearchDeps, searchForUser } from "../search";
import { type BrowserDeviceRow, pairedBrowser } from "./devices";

/**
 * What the workspace already has about the page in front (ADR 0335 §3): what holds its address, then what holds its
 * name, as the browser's owner may read it. No model and no embedding: the page's address goes nowhere else, and is
 * neither stored nor logged.
 */
const { artifacts, channels, issueAssignees, issues, searchDocuments: docs, users, agents, wikiPages } = schema;

const KINDS = ["message", "issue", "file", "wiki"] as const;
export interface TeamKnows {
  kind: (typeof KINDS)[number];
  id: string;
  title: string;
  /** Who wrote it, or whose task it is. */
  by: string | null;
  mine: boolean;
  /** The channel it was said in. */
  channel: string | null;
  at: string;
  /** A task's day, `YYYY-MM-DD`. */
  due: string | null;
  /** Its page in the app, from the server's root. */
  path: string;
}
const SHOWN = 3;

/** The address people paste: no protocol, `www.`, query, fragment or last slash. Null for a site's first page. */
export function pageAddress(url: string): string | null {
  const page = URL.parse(url);
  if (!page || !/^https?:$/.test(page.protocol)) return null;
  const path = page.pathname.replace(/\/+$/, "");
  return path ? `${page.host.replace(/^www\./, "")}${path}` : null;
}

/** The page's own name in its title, apart from the site's and from counters. Null when it says too little. */
export function pageName(title: string): string | null {
  const words = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  const [name = ""] = title
    .replace(/["“”]/g, " ")
    .replace(/^\s*\(\d+\+?\)\s*/, "")
    .split(/\s+[-–—|·•»]\s+/)
    .map((part) => part.replace(/^((re|fwd?|enc|res):\s*)+/i, "").trim())
    .sort((a, b) => words(b) - words(a));
  return words(name) >= 2 && name.length >= 6 ? cutText(name, 120) : null;
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ");
/** `/deals/7` is not `/deals/70`, nor the page of everything under it. */
export function holdsAddress(text: string, address: string) {
  const body = text.toLowerCase();
  const wanted = address.toLowerCase();
  for (let at = body.indexOf(wanted); at >= 0; at = body.indexOf(wanted, at + 1))
    if (
      /(^|[^\w.-]|[^\w.-]www\.|^www\.)$/.test(body.slice(Math.max(0, at - 5), at)) &&
      /^\/?([?#]|[.,;:!]*(?![\w/.%-]))/.test(body.slice(at + wanted.length))
    )
      return true;
  return false;
}

export async function teamKnows(
  deps: SearchDeps,
  device: BrowserDeviceRow,
  page: { url: string; title: string },
): Promise<TeamKnows[]> {
  const { db } = deps;
  const { orgId, ownerUserId } = device;
  const address = pageAddress(page.url);
  const name = pageName(page.title);
  if (!address && !name) return [];
  const { agents: here } = await pairedBrowser(db, device);
  // Their own talk with these agents is what the panel shows already.
  const own = here.length
    ? await db
        .select({ id: channels.id })
        .from(channels)
        .where(
          and(
            eq(channels.orgId, orgId),
            inArray(
              channels.dmKey,
              here.map((a) => personAgentDmKey(ownerUserId, a.id)),
            ),
          ),
        )
    : [];
  const skip = new Set(own.map((c) => c.id));
  const search = (text: string) =>
    searchForUser(deps, ownerUserId, orgId, { text, kinds: [...KINDS], limit: 12, wordsOnly: true });
  const [byAddress, byName] = await Promise.all([
    address ? search(`"${address}" OR "${address}/" OR "www.${address}"`) : [],
    name ? search(`"${name}"`) : [],
  ]);
  const found = [...byAddress, ...byName].filter(
    (h, i, all) => !h.channelIds.some((id) => skip.has(id)) && all.findIndex((o) => o.sourceId === h.sourceId) === i,
  );
  if (!found.length) return [];
  // The search may answer with something close to the words: only what really holds the address or the name shows.
  const texts = await db
    .select({ id: docs.sourceId, text: sql<string>`${docs.title} || ' ' || ${docs.body}` })
    .from(docs)
    .where(
      and(
        eq(docs.orgId, orgId),
        inArray(
          docs.sourceId,
          found.map((h) => h.sourceId),
        ),
      ),
    );
  const textOf = new Map(texts.map((d) => [d.id, d.text]));
  const holds = (id: string) => {
    const text = textOf.get(id) ?? "";
    if (address && holdsAddress(text, address)) return 2;
    return name && fold(text).includes(fold(name)) ? 1 : 0;
  };
  const ranked = found
    .map((hit) => ({ hit, rank: holds(hit.sourceId) }))
    .filter((r) => r.rank > 0)
    .sort((a, b) => b.rank - a.rank)
    .map((r) => r.hit);
  // A few more than shown: a message that is only the link has nothing to say and gives its place.
  return (await described(db, device, ranked.slice(0, SHOWN * 3))).slice(0, SHOWN);
}

type Hits = Awaited<ReturnType<typeof searchForUser>>;
async function described(db: Database, { orgId, ownerUserId }: BrowserDeviceRow, found: Hits): Promise<TeamKnows[]> {
  const hits = await describeHits(db, orgId, found);
  const of = (kind: string) => hits.filter((h) => h.kind === kind).map((h) => h.sourceId);
  const rooms = hits.flatMap((h) => (h.kind === "message" ? h.channelIds : []));
  const [tasks, files, pages, named] = await Promise.all([
    of("issue").length
      ? db
          .select({
            id: issues.id,
            number: issues.number,
            title: issues.title,
            due: issues.dueDate,
            userId: users.id,
            user: users.name,
            agent: agents.name,
          })
          .from(issues)
          .leftJoin(issueAssignees, eq(issueAssignees.issueId, issues.id))
          .leftJoin(users, and(eq(issueAssignees.assigneeType, "person"), eq(users.id, issueAssignees.assigneeId)))
          .leftJoin(
            agents,
            and(eq(issueAssignees.assigneeType, "agent"), sql`${agents.id}::text = ${issueAssignees.assigneeId}`),
          )
          .where(and(eq(issues.orgId, orgId), inArray(issues.id, of("issue"))))
      : [],
    of("file").length
      ? db
          .select({
            id: artifacts.id,
            by: artifacts.updatedById,
            at: artifacts.updatedAt,
            user: users.name,
            agent: agents.name,
          })
          .from(artifacts)
          .leftJoin(users, and(eq(artifacts.updatedByType, "person"), eq(users.id, artifacts.updatedById)))
          .leftJoin(
            agents,
            and(eq(artifacts.updatedByType, "agent"), sql`${agents.id}::text = ${artifacts.updatedById}`),
          )
          .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, of("file"))))
      : [],
    of("wiki").length
      ? db
          .select({ id: wikiPages.id, slug: wikiPages.slug, title: wikiPages.title })
          .from(wikiPages)
          .where(and(eq(wikiPages.orgId, orgId), inArray(wikiPages.id, of("wiki"))))
      : [],
    rooms.length
      ? db
          .select({ id: channels.id, name: channels.name, kind: channels.kind })
          .from(channels)
          .where(and(eq(channels.orgId, orgId), inArray(channels.id, rooms)))
      : [],
  ]);
  return hits.flatMap((h): TeamKnows[] => {
    const base = { kind: h.kind as TeamKnows["kind"], id: h.sourceId, title: h.title, at: h.createdAt.toISOString() };
    const rest = { by: null, mine: false, channel: null, due: null };
    if (h.kind === "message") {
      const room = named.find((c) => c.id === h.channelIds[0]);
      // The link itself says nothing: the words beside it do, else the thread it answers.
      const words = replyExcerpt(h.snippet.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, " "), 100)
        .replace(/[\s:,;-]+$/, "")
        .trim();
      const title = words || h.threadTitle || "";
      if (!room || !title) return [];
      const path = messagePath(orgId, { id: h.sourceId, channelId: room.id, threadId: h.threadId });
      const mine = h.author?.type === "person" && h.author.id === ownerUserId;
      return [
        {
          ...base,
          title,
          by: h.author?.name ?? null,
          mine,
          channel: room.kind === "channel" ? room.name : null,
          due: null,
          path,
        },
      ];
    }
    if (h.kind === "issue") {
      const rows = tasks.filter((i) => i.id === h.sourceId);
      const task = rows.find((i) => i.userId === ownerUserId) ?? rows[0];
      if (!task) return [];
      const { title, number, due, userId, user, agent } = task;
      return [
        {
          ...base,
          ...rest,
          title,
          by: user ?? agent,
          mine: userId === ownerUserId,
          due,
          path: `/org/${orgId}/issues/${number}`,
        },
      ];
    }
    if (h.kind === "file") {
      const file = files.find((f) => f.id === h.sourceId);
      if (!file) return [];
      const at = file.at.toISOString();
      return [
        {
          ...base,
          ...rest,
          at,
          by: file.user ?? file.agent,
          mine: file.by === ownerUserId,
          path: filePath(orgId, file.id),
        },
      ];
    }
    const wiki = pages.find((p) => p.id === h.sourceId);
    return wiki ? [{ ...base, ...rest, title: wiki.title, path: `/org/${orgId}/wiki/${wiki.slug}` }] : [];
  });
}
