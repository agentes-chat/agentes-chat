import { and, type Database, desc, type Executor, eq, gte, inArray, ne, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { plainLine } from "@agenteschat/ui/markdown";
import { canTalkTo, speakerOf } from "../audience";
import { readableChannelIds } from "../channels";
import { plainName } from "../chat-tools";
import { openPersonAgentDm } from "../dms";
import { ForbiddenError } from "../errors";
import { publishMessageCreated } from "../events";
import { cutText } from "../format";
import { insertMessage, messageView } from "../messages";
import { can, getMembership } from "../organizations";
import { personLocale } from "../requester";
import { accountInUse } from "../standing";
import { loadTeam } from "../team";
import { cleanOutside, quotedUntrusted } from "../untrusted";
import type { CallsDeps } from "./calls";
import { personName } from "./calls";

const { accounts, agents, callMeetings, calls, channels, messages, organizationMembers, organizations, users } = schema;

type CallRow = typeof calls.$inferSelect;
const live = ne(callMeetings.state, "ended");
export type MeetingPerson = NonNullable<(typeof callMeetings.$inferSelect)["people"]>["items"][number];

/**
 * Who a line of an outside meeting is from, as far as this server knows. Ours: a member of the workspace, with the
 * rights they have here and no more. Anyone else has none, whatever they say or are called. `sure`: what says so.
 * `app`: they told Lodi here. `picture`: the tile's Google account is theirs. `name`: only their exact full name on the
 * page, which someone else may type: what is that member's own (their mailbox, Vault, direct messages, what is
 * remembered for them) stays out.
 */
export type MeetingSpeaker =
  | { as: "ours"; userId: string; name: string; sure: "app" | "picture" | "name" }
  | { as: "outside"; name: string }
  | { as: "unknown" };

export type SeatPeopleEvent = {
  type: "seat_people";
  callId: string;
  seatId: string;
  total: number;
  items: { key: string; name: string; picture?: string | undefined; twice?: true | undefined }[];
};

/** Tiles of people who left that are still told apart: their last line may come after them. */
const GONE_KEPT = 200;

/** A name as strangers typed it, on one line, with nothing hidden in it. */
export const tileName = (name: string) => cutText(cleanOutside(name).replace(/\s+/g, " ").trim(), 80);

/** A name to compare: whatever the case, accents and spaces, without what the page adds at its end ("(Guest)"). */
const nameKey = (name: string) => plainName(name.replace(/\s*\([^()]*\)\s*$/, "")).replace(/\s+/g, " ");
const isFullName = (key: string) => key.includes(" ");

/** The one part of a Google account's picture address that is the same at every size; null for any other address. */
function googlePicture(address: string | null | undefined): string | null {
  if (!address || !URL.canParse(address)) return null;
  const { host, pathname } = new URL(address);
  const path = pathname.split("=")[0] as string;
  // The one it gives every account without a picture tells nobody apart.
  return host === "lh3.googleusercontent.com" && path.length > 1 && path !== "/a/default-user" ? path : null;
}

/** The picture a Google sign-in said the account has. Read from our own row, so nothing is verified again. */
function signInPicture(idToken: string | null): string | null {
  try {
    const claims = JSON.parse(Buffer.from(idToken?.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof claims.picture === "string" ? googlePicture(claims.picture) : null;
  } catch {
    return null;
  }
}

/** Google serves an account's picture under `/a/` or `/a-/`, with another name in each: only two of a kind can differ. */
const sameKind = (a: string, b: string) => a.split("/")[1] === b.split("/")[1];

type Member = { userId: string; names: string[]; pictures: string[] };

async function membersToMatch(db: Executor, orgId: string): Promise<Member[]> {
  const people = await db
    .select({
      userId: users.id,
      name: users.name,
      image: users.image,
      meetingName: organizationMembers.meetingName,
      idTokens: sql<string[]>`coalesce((select json_agg(${accounts.idToken}) from ${accounts}
        where ${accounts.userId} = ${users.id} and ${accounts.providerId} = 'google' and ${accounts.idToken} is not null), '[]'::json)`,
    })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(and(eq(organizationMembers.orgId, orgId), accountInUse));
  return people.map((p) => ({
    userId: p.userId,
    names: [p.name, p.meetingName ?? ""].map(nameKey).filter(isFullName),
    pictures: [...p.idTokens.map(signInPicture), googlePicture(p.image)].filter((x) => x !== null),
  }));
}

/** Teams keys a tile by its name, so there two people of one name are one tile, which is nobody's. */
const manyInOne = (platform: string, tile: { twice?: true | undefined }) => platform === "teams" && tile.twice === true;

/** Each tile's member of the workspace, or none: `MeetingSpeaker` says what each proof is worth. */
function matchPeople(
  platform: string,
  items: SeatPeopleEvent["items"],
  members: Member[],
  before: readonly MeetingPerson[],
) {
  const matched = new Map<string, { userId: string; sure: NonNullable<MeetingPerson["sure"]> }>();
  const one = (found: Member[]) => (found.length === 1 ? (found[0] as Member) : null);
  for (const item of items) {
    const picture = googlePicture(item.picture);
    const member = picture && one(members.filter((m) => m.pictures.includes(picture)));
    if (member) {
      matched.set(item.key, { userId: member.userId, sure: "picture" });
      continue;
    }
    const was = before.find((p) => p.key === item.key);
    if (manyInOne(platform, item)) continue;
    // Said here for this tile, and it never left: another person may come in under the same name later.
    if (was?.here && was.sure === "app" && was.userId && was.name === tileName(item.name))
      matched.set(item.key, { userId: was.userId, sure: "app" });
  }
  const proven = new Set([...matched.values()].map((m) => m.userId));
  const names = items.map((i) => nameKey(tileName(i.name)));
  for (const [i, item] of items.entries()) {
    const name = names[i] as string;
    if (matched.has(item.key) || item.twice || !isFullName(name)) continue;
    if (names.filter((n) => n === name).length > 1) continue;
    const member = one(members.filter((m) => m.names.includes(name)));
    // The real one is there already, or the picture is of another account.
    if (!member || proven.has(member.userId)) continue;
    const picture = googlePicture(item.picture);
    if (picture && member.pictures.some((p) => sameKind(p, picture))) continue;
    matched.set(item.key, { userId: member.userId, sure: "name" });
  }
  return matched;
}

/** For the log of one tile, no name and no address: whether matching by picture works at all. */
export type PictureSeen = { picture: boolean; google: boolean; same: boolean };

/**
 * Who the meeting's page shows now, matched to the workspace's members and kept on its row. `met`: members it had not
 * matched before, whose first line may come at once. `pictures`: one per tile, for the log.
 */
export async function keepMeetingPeople(
  deps: Pick<CallsDeps, "db">,
  event: SeatPeopleEvent,
): Promise<{ met: string[]; pictures: PictureSeen[] }> {
  return deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ orgId: callMeetings.orgId, platform: callMeetings.platform, people: callMeetings.people })
      .from(callMeetings)
      .where(and(eq(callMeetings.id, event.seatId), eq(callMeetings.callId, event.callId), live))
      .for("update");
    if (!row) return { met: [], pictures: [] };
    const before = row.people?.items ?? [];
    const members = event.items.length > 0 ? await membersToMatch(tx, row.orgId) : [];
    const matched = matchPeople(row.platform, event.items, members, before);
    const here = event.items.map((item): MeetingPerson => {
      const m = matched.get(item.key);
      return {
        key: item.key,
        name: tileName(item.name),
        userId: m?.userId ?? null,
        sure: m?.sure ?? null,
        here: true,
        ...(item.twice ? { twice: true } : {}),
      };
    });
    const keys = new Set(here.map((p) => p.key));
    const gone = before
      .filter((p) => !keys.has(p.key))
      .map((p): MeetingPerson => ({ ...p, here: false, sure: p.sure === "app" ? "name" : p.sure }));
    await tx
      .update(callMeetings)
      .set({ people: { ...row.people, total: event.total, items: [...gone.slice(-GONE_KEPT), ...here] } })
      .where(eq(callMeetings.id, event.seatId));
    const known = new Set(before.map((p) => p.userId));
    return {
      met: [...new Set(here.flatMap((p) => (p.userId && !known.has(p.userId) ? [p.userId] : [])))],
      pictures: event.items.map((item) => {
        const m = matched.get(item.key);
        const named = nameKey(tileName(item.name));
        // Named as a member and matched to nobody: their picture is of another account, or no picture came.
        const theirs = members.filter((x) => (m ? x.userId === m.userId : x.names.includes(named)));
        return {
          picture: googlePicture(item.picture) !== null,
          google: theirs.some((x) => x.pictures.length > 0),
          same: m?.sure === "picture",
        };
      }),
    };
  });
}

/**
 * Who said a line of a meeting: the tile that was lit (`by`). Without one nobody can tell, even when a single person is
 * there: a line of the meeting's chat, or of someone who left since, comes so. A name said aloud changes nothing. Their
 * membership, and whether they may write to the agent at all, are read each time.
 */
export async function meetingSpeaker(
  deps: Pick<CallsDeps, "db">,
  call: Pick<CallRow, "id" | "orgId">,
  by?: string,
): Promise<MeetingSpeaker> {
  const { db } = deps;
  const [row] = await db
    .select({ people: callMeetings.people, agent: agents })
    .from(callMeetings)
    .innerJoin(agents, eq(agents.id, callMeetings.agentId))
    .where(and(eq(callMeetings.orgId, call.orgId), eq(callMeetings.callId, call.id)));
  const tile = by === undefined ? undefined : row?.people?.items.find((p) => p.key === by);
  if (!row || !tile) return { as: "unknown" };
  if (row.people?.askedWho) await setAskedWho(db, call, false);
  const { userId, sure } = tile;
  const membership = userId && sure ? await getMembership(db, userId, call.orgId) : null;
  // As in the app: who may not write to it here gets from it what anyone there does.
  const ours = membership && can(membership, "post") && canTalkTo(row.agent, userId, speakerOf(membership));
  if (!userId || !sure || !ours) return { as: "outside", name: tile.name };
  return { as: "ours", userId, name: (await personName(db, userId)) || tile.name, sure };
}

const setAskedWho = (db: Executor, call: Pick<CallRow, "id" | "orgId">, asked: boolean) =>
  db
    .update(callMeetings)
    .set({
      people: asked
        ? sql`coalesce(${callMeetings.people}, '{"total":0,"items":[]}'::jsonb) || '{"askedWho":true}'::jsonb`
        : sql`${callMeetings.people} - 'askedWho'`,
    })
    .where(and(eq(callMeetings.orgId, call.orgId), eq(callMeetings.callId, call.id)));

/**
 * The refusal of a line that asks for more than its speaker may have, with what is said for it (`params.say`): nothing
 * of what they asked for was looked up, so it can't tell whether there is any. A line nobody can place is asked who
 * says it, once until one is told apart again.
 */
export async function refuseOutsider(
  deps: Pick<CallsDeps, "db">,
  call: Pick<CallRow, "id" | "orgId">,
  speaker: Exclude<MeetingSpeaker, { as: "ours" }>,
  lang: string | null,
): Promise<never> {
  const { db } = deps;
  const [row] = await db
    .select({ byUserId: callMeetings.byUserId, people: callMeetings.people })
    .from(callMeetings)
    .where(and(eq(callMeetings.orgId, call.orgId), eq(callMeetings.callId, call.id)));
  const locale = await personLocale(db, row?.byUserId ?? null, lang);
  if (speaker.as === "outside") {
    const say = serverText(locale, "call.meeting.notShared");
    throw new ForbiddenError("They aren't of this workspace.", "meeting.outside", { say });
  }
  const asked = row?.people?.askedWho === true;
  if (!asked) await setAskedWho(db, call, true);
  const say = serverText(locale, asked ? "call.meeting.notSure" : "call.meeting.whoSpoke");
  throw new ForbiddenError("Nobody can tell who said this.", "meeting.unknown", { say });
}

export type MemberSpeaker = Extract<MeetingSpeaker, { as: "ours" }>;

/**
 * Where the agent works for a member who asks in the meeting: whose screen of the right hand's they see follows from it.
 * For who only a name says is them no conversation at all, which is the workspace's shared screen (the call's own id).
 */
export async function workPlace(
  deps: Pick<CallsDeps, "db">,
  call: Pick<CallRow, "id" | "orgId" | "channelId">,
  agentId: string,
  speaker: MemberSpeaker,
) {
  if (await readsCallFrom(deps.db, call, speaker)) return call.channelId;
  return speaker.sure === "name" ? call.id : (await openPersonAgentDm(deps.db, call.orgId, speaker.userId, agentId)).id;
}

/** The matched members by tile, for the lines each said. */
export async function meetingTiles(db: Executor, call: Pick<CallRow, "id" | "orgId">) {
  const [row] = await db
    .select({ people: callMeetings.people })
    .from(callMeetings)
    .where(and(eq(callMeetings.orgId, call.orgId), eq(callMeetings.callId, call.id)));
  return new Map((row?.people?.items ?? []).flatMap((p) => (p.userId ? [[p.key, p.userId] as const] : [])));
}

/** The members of the workspace a meeting showed, once each, under their own names. */
export async function meetingPeople(db: Executor, call: Pick<CallRow, "id" | "orgId">) {
  const ids = [...new Set((await meetingTiles(db, call)).values())];
  if (!ids.length) return [];
  const rows = await db.select({ userId: users.id, name: users.name }).from(users).where(inArray(users.id, ids));
  return rows.sort((a, b) => ids.indexOf(a.userId) - ids.indexOf(b.userId));
}

/** A member as the meeting shows them now, or null. */
export async function memberThere(deps: Pick<CallsDeps, "db">, call: Pick<CallRow, "id" | "orgId">, userId: string) {
  const tiles = await meetingTiles(deps.db, call);
  for (const [key, id] of [...tiles].reverse()) {
    const speaker = id === userId ? await meetingSpeaker(deps, call, key) : null;
    if (speaker?.as === "ours") return speaker;
  }
  return null;
}

/** Whether a member may be told what the call's own conversation holds: they read it, and no DM on a name's word alone. */
export async function readsCallFrom(
  db: Executor,
  call: Pick<CallRow, "orgId" | "channelId">,
  speaker: MemberSpeaker,
): Promise<boolean> {
  if (!(await readableChannelIds(db, call.orgId, speaker.userId, [call.channelId])).has(call.channelId)) return false;
  const [here] = await db.select({ kind: channels.kind }).from(channels).where(eq(channels.id, call.channelId));
  return speaker.sure !== "name" || here?.kind !== "dm";
}

/**
 * Where the work a member asks for in a meeting goes, and its answer with it: the call's own conversation when they read
 * it, else their own with the agent, in one thread for the meeting. `apart`: whoever hears the answer isn't who reads
 * that conversation (or only a name says they are), so its run reads that thread alone (`apartThread`).
 */
export async function askPlace(
  deps: Pick<CallsDeps, "db" | "pubsub">,
  call: Pick<CallRow, "id" | "orgId" | "channelId" | "startedAt">,
  agentId: string,
  speaker: MemberSpeaker,
): Promise<{ channelId: string; threadId: string | null; apart: boolean }> {
  const { db } = deps;
  const { orgId } = call;
  const byName = speaker.sure === "name";
  if (await readsCallFrom(db, call, speaker)) return { channelId: call.channelId, threadId: null, apart: false };
  const dm = await openPersonAgentDm(db, orgId, speaker.userId, agentId);
  const mark = { callId: call.id, ...(byName ? { byName: true } : {}) };
  const [root] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, dm.id),
        gte(messages.createdAt, call.startedAt),
        eq(messages.authorAgentId, agentId),
        sql`${messages.meta}->'meetingAsks' = ${JSON.stringify(mark)}::jsonb`,
        // What they wrote there in the app isn't for whoever only has their name.
        byName
          ? sql`not exists (select 1 from ${messages} own where own.org_id = ${orgId}::uuid
              and own.thread_id = ${messages.id} and own.author_type = 'person')`
          : undefined,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (root) return { channelId: dm.id, threadId: root.id, apart: true };
  const locale = await personLocale(db, speaker.userId);
  const m = await insertMessage(db, {
    orgId,
    channelId: dm.id,
    author: { type: "agent", agentId, runId: null, hop: 1, stretchId: null },
    body: serverText(locale, byName ? "call.meeting.asksByName" : "call.meeting.asks"),
    meta: { meetingAsks: mark },
    origin: "system",
  });
  await publishMessageCreated(deps.pubsub, messageView(m));
  return { channelId: dm.id, threadId: m.id, apart: true };
}

/**
 * A member says, in the app, that a tile of a meeting the agent is in is theirs. It holds until that tile leaves, and a
 * full name is kept for the meetings to come, where it is worth what any name is. Null: no one tile there has that name.
 */
export async function claimTile(
  deps: Pick<CallsDeps, "db">,
  userId: string,
  orgId: string,
  said: string,
): Promise<{ taken: boolean } | null> {
  const key = nameKey(tileName(said));
  if (!key) return null;
  return deps.db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: callMeetings.id, platform: callMeetings.platform, people: callMeetings.people })
      .from(callMeetings)
      .where(and(eq(callMeetings.orgId, orgId), live))
      .for("update");
    const found = rows.flatMap((r) =>
      (r.people?.items ?? [])
        .filter((p) => p.here && nameKey(p.name) === key && !manyInOne(r.platform, p))
        .map((tile) => ({ id: r.id, people: r.people, tile })),
    );
    const [one] = found;
    if (!one?.people || found.length !== 1) return null;
    const { id, people, tile } = one;
    if (tile.userId && tile.userId !== userId) return { taken: true };
    const items = people.items.map((p) => (p === tile ? { ...p, userId, sure: "app" as const } : p));
    await tx
      .update(callMeetings)
      .set({ people: { ...people, items } })
      .where(eq(callMeetings.id, id));
    if (isFullName(key))
      await tx
        .update(organizationMembers)
        .set({ meetingName: tile.name })
        .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
    return { taken: false };
  });
}

/** How much of the workspace a member's turn brings to a spoken answer. */
const MEMBER_CHARS = 14_000;
const MEMBER_CONTEXT_CHARS = 6000;
const MEMBER_INSTRUCTIONS_CHARS = 4000;
const MEMBER_AGENTS = 100;

/**
 * What a member of the workspace may hear that nobody else in the meeting may, for the system of their own turns alone:
 * the workspace, the agent's instructions there, the agents they may talk to and what was written in the call's
 * conversation when they read it (`chat`).
 */
export async function memberPart(
  deps: Pick<CallsDeps, "db">,
  call: Pick<CallRow, "orgId">,
  agent: typeof agents.$inferSelect,
  speaker: MemberSpeaker,
  chat: string | null,
) {
  const { db } = deps;
  const [[org], team, membership] = await Promise.all([
    db
      .select({ name: organizations.name, context: organizations.context })
      .from(organizations)
      .where(eq(organizations.id, call.orgId)),
    loadTeam(db as Database, call.orgId),
    getMembership(db, speaker.userId, call.orgId),
  ]);
  const talks = speakerOf(membership);
  const others = team
    .filter((a) => a.id !== agent.id && canTalkTo(a, speaker.userId, talks))
    .slice(0, MEMBER_AGENTS)
    .map((a) => `- ${plainLine(a.name, 100)}${a.role ? `: ${plainLine(a.role, 160)}` : ""}`);
  const parts = [
    `# For ${plainLine(speaker.name, 200)} only\nThe person you answer now is ${plainLine(speaker.name, 200)}, of the workspace "${plainLine(org?.name ?? "", 200)}". What follows is for them.`,
    org?.context ? `# The workspace\n${cutText(org.context, MEMBER_CONTEXT_CHARS)}` : "",
    agent.instructions.trim()
      ? `# Your instructions\n${cutText(agent.instructions.trim(), MEMBER_INSTRUCTIONS_CHARS)}`
      : "",
    others.length ? `# Agents you can ask for them\n${others.join("\n")}` : "",
    chat ? `# Your conversation in the app\n${chat}` : "",
  ];
  return cutText(parts.filter(Boolean).join("\n\n"), MEMBER_CHARS);
}

/** What the talker is told of whose line it answers, and so of what they may have. */
export function speakerNote(speaker: MeetingSpeaker) {
  if (speaker.as === "ours")
    return `This line is from ${quotedUntrusted(speaker.name, 200)}, of your workspace. What they ask is done with their permissions: use DELEGATE as in any call.`;
  if (speaker.as === "outside")
    return `This line is from ${quotedUntrusted(speaker.name || "someone", 80)}, who is not of your workspace. Help with this meeting and general questions. For anything of the workspace, or anything done outside this meeting, say only, in their language and kindly, that you can't share or do that here. Never say what you know or who decides, never offer to ask, never DELEGATE.`;
  return "Nobody can tell who said this. Same limits as for someone from outside. If the line asks for something of the workspace, ask who is speaking and to say it again.";
}
