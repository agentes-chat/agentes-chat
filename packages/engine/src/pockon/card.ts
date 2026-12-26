import { and, eq, inArray, schema } from "@agenteschat/db";
import { eventMeeting } from "@agenteschat/ui/meeting-link";
import type { AppPrincipal } from "../apps/grants";
import { actorHandles, confirmCalendarProposal, dismissCalendarProposal } from "../calendar";
import { decideProposal, listProposals, settingsCardOf } from "../context/proposals";
import { ForbiddenError, NotFoundError } from "../errors";
import { decideCommand, listMissionCommands } from "../mission-commands";
import { getMissionRow, missionRole } from "../missions";
import { can, getMembership } from "../organizations";
import { deletes, type SettingLine } from "../settings-proposals";
import { createTeam, denyTeam, teamProposalOf } from "../team-proposals";
import { pockonLooks } from "./look";
import { cardKindOf, changesUnder, type PockonCardKind } from "./saying";
import { bytesOf, POCKON_LIMITS, POCKON_MAX_BYTES, type PockonDeps } from "./service";
import { pockonClock } from "./when";

const NANO_PER_USD = 1_000_000_000;

type Message = { id: string; meta: Record<string, unknown> | null; agentId: string };
type Deps = Pick<PockonDeps, "db">;
type Who = { orgId: string; userId: string; scopes: readonly string[] };
interface Card {
  /** What the gadget shows; `decide` false: it says that it waits in the app. */
  data: { decide: boolean } & Record<string, unknown>;
  expiresAt?: string;
}

/** An event to say yes to: when, with whom and where. A repeating one says more than fits: the app shows it. */
async function eventCard(deps: Deps, who: Who, m: Message): Promise<Card | null> {
  const p = schema.calendarProposals;
  const [row] = await deps.db
    .select()
    .from(p)
    .where(and(eq(p.orgId, who.orgId), eq(p.id, String(m.meta?.calendarProposalId))));
  if (row?.status !== "pending" || row.requesterUserId !== who.userId) return null;
  const guests = row.participants as { type: "person" | "agent"; id: string }[];
  const [clock, names, room] = await Promise.all([
    pockonClock(deps.db, who.orgId, who.userId),
    actorHandles(deps.db, who.orgId, guests),
    row.callChannelId
      ? deps.db
          .select({ name: schema.channels.name })
          .from(schema.channels)
          .where(eq(schema.channels.id, row.callChannelId))
      : [],
  ]);
  const meeting = eventMeeting(row.location);
  return {
    data: {
      title: row.title,
      start: clock(row.startAt),
      end: clock(row.endAt),
      with: guests.map((g) => names.get(`${g.type}:${g.id}`) ?? "?"),
      // A meeting's link opens the meeting: its name is enough to decide.
      place: room[0]
        ? `#${room[0].name}`
        : meeting
          ? { meet: "Google Meet", teams: "Microsoft Teams" }[meeting.platform]
          : (row.location ?? ""),
      note: [row.note, row.description].filter(Boolean).join("\n"),
      decide: !row.rule || (row.rule as { freq?: unknown }).freq === "once",
    },
  };
}

/** A command that a mission's executor waits to run on the person's computer: whole, or in the app. */
async function runCard(deps: Deps, who: Who, m: Message): Promise<Card | null> {
  const ref = m.meta?.missionCommand as { id?: unknown; missionId?: unknown };
  const mission = await getMissionRow(deps.db, String(ref.missionId));
  if (mission?.orgId !== who.orgId) return null;
  const role = await missionRole(deps.db, mission, who.userId);
  if (role !== "owner" && role !== "decide") return null;
  const { commands } = await listMissionCommands(deps, who.userId, who.orgId, mission.id);
  const asked = commands.find((c) => c.id === ref.id);
  if (asked?.state !== "pending") return null;
  const computers = schema.machines;
  const [computer] = mission.machineId
    ? await deps.db.select({ name: computers.name }).from(computers).where(eq(computers.id, mission.machineId))
    : [];
  const whole = asked.command.length <= POCKON_LIMITS.approvalBody && !asked.command.endsWith("…");
  return {
    data: {
      title: mission.title.slice(0, 80),
      on: computer?.name ?? "",
      body: whole ? asked.command : "",
      decide: whole,
    },
    expiresAt: asked.expiresAt,
  };
}

/** A value of a setting as words, or as one of the gadget's own (`{is}`); null when only the app can show it. */
function settingValue(l: SettingLine, side: "from" | "to"): string | { is: string } | null {
  const v = l[side];
  const label = l.label?.[side];
  switch (l.field) {
    case "media_replies":
    case "learns_skills":
    case "skill":
      return { is: v === true ? "on" : "off" };
    case "archive":
      return { is: v === true ? "archived" : "active" };
    case "channel_add":
    case "channel_remove":
    case "reply_mode":
      return { is: v == null ? "not_in" : v === true ? "answers_all" : "answers_mentions" };
    case "budget":
      return typeof v === "number" ? `US$ ${(v / NANO_PER_USD).toFixed(2)}` : { is: "standard" };
    case "effort":
      return typeof v === "string" && v ? v : { is: "standard" };
    case "handle":
      return typeof v === "string" && v ? `@${v}` : { is: "none" };
    case "model":
    case "name":
    case "group":
      return label ?? (typeof v === "string" && v ? v : { is: "none" });
    default:
      return label ?? (v == null ? { is: "none" } : null);
  }
}

/** The changes on this message that are this person's to make, also what a review left for their tap. */
async function changesFor(deps: Deps, who: Who, meta: Message["meta"]) {
  const card = settingsCardOf(meta) ?? changesUnder(meta);
  if (!card || card.forUserId !== who.userId) return [];
  const rows = await listProposals(deps.db, who.userId, who.orgId, { ids: card.proposalIds });
  return rows.filter((r) => r.canDecide || r.applicable);
}

/** What would change of whom, how it is and how it will be. All of it is the person's to decide, or the app shows it. */
async function settingsCard(deps: Deps, who: Who, m: Message): Promise<Card | null> {
  const open = await changesFor(deps, who, m.meta);
  if (!open.length) return null;
  const ids = open.flatMap((r) => (r.agentId ? [r.agentId] : []));
  const channelIds = open.flatMap((r) => (r.settings ?? []).flatMap((l) => (l.channelId ? [l.channelId] : [])));
  const { agents: a, channels: c } = schema;
  const [team, rooms] = await Promise.all([
    ids.length ? deps.db.select({ id: a.id, name: a.name }).from(a).where(inArray(a.id, ids)) : [],
    channelIds.length ? deps.db.select({ id: c.id, name: c.name }).from(c).where(inArray(c.id, channelIds)) : [],
  ]);
  let plain = true;
  const changes = open.flatMap((r) =>
    (r.settings ?? []).map((l) => {
      const [from, to] = [settingValue(l, "from"), settingValue(l, "to")];
      // What stops an agent, or is a person's own AI, says more in the app.
      if (from === null || to === null || l.pausesNow || l.person) plain = false;
      const about = l.channelId
        ? `#${rooms.find((x) => x.id === l.channelId)?.name ?? "?"}`
        : l.skillId
          ? (l.label?.to ?? "?")
          : "";
      return {
        who: team.find((x) => x.id === r.agentId)?.name ?? "?",
        field: l.field,
        about,
        from: from ?? "",
        to: to ?? "",
      };
    }),
  );
  const decide = plain && changes.length > 0 && open.every((r) => r.settings?.length && !deletes(r));
  return { data: { changes: decide ? changes : [], decide } };
}

/** Several new agents: who they are, what each one does and all they would get. What each is told stays in the app. */
async function teamCard(deps: Deps, who: Who, m: Message): Promise<Card | null> {
  const card = teamProposalOf(m.meta);
  if (card?.state !== "pending" || card.forUserId !== who.userId || Date.parse(card.expiresAt) <= Date.now())
    return null;
  const { params } = card;
  const lookOf = await pockonLooks(deps.db, who.orgId);
  return {
    data: {
      agents: params.agents.map((a) => ({ name: a.name, does: a.line, look: lookOf(a.appearance) })),
      gets: [
        ...params.newChannels.map((c) => `#${c}`),
        ...params.agents.flatMap((a) => (a.channel ? [`${a.name}: #${a.channel}`] : [])),
        ...params.agents.flatMap((a) => a.routines.map((r) => `${a.name}: ${r.name}, ${r.schedule}`)),
        ...(params.apps ?? []),
        ...params.skills.map((s) => s.title),
      ],
      // What they will ask the person before doing.
      approvals: params.approvals,
      decide: can(await getMembership(deps.db, who.userId, who.orgId), "create_agents"),
    },
    expiresAt: card.expiresAt,
  };
}

const CARDS: Record<PockonCardKind, (deps: Deps, who: Who, m: Message) => Promise<Card | null>> = {
  event: eventCard,
  run: runCard,
  settings: settingsCard,
  team: teamCard,
};

/** The card on this message as the gadget shows it; null when it waits for nobody, or for somebody else. */
export async function pockonCard(deps: Deps, who: Who, m: Message) {
  const kind = cardKindOf(m.meta);
  const card = kind && (await CARDS[kind](deps, who, m));
  if (!kind || !card) return null;
  const data = { type: kind, id: m.id, agent: m.agentId, ...card.data };
  data.decide = card.data.decide && who.scopes.includes("manage") && bytesOf(data) <= POCKON_MAX_BYTES;
  return {
    expiresAt: card.expiresAt ? new Date(card.expiresAt) : null,
    // As with an approval, nobody says yes to what they can't see whole.
    data: data.decide ? data : { type: "open_app", id: m.id, agent: m.agentId, text: "", more: false },
  };
}

/** The person's yes or no to a card on the gadget: the app's own call, under their own permissions, never "always". */
export async function decideCardFromPockon(deps: PockonDeps, p: AppPrincipal, messageId: string, yes: boolean) {
  const m = schema.messages;
  const [row] = await deps.db
    .select({ id: m.id, meta: m.meta, agentId: m.authorAgentId, channelId: m.channelId, gone: m.deletedAt })
    .from(m)
    .where(and(eq(m.orgId, p.orgId), eq(m.id, messageId)));
  const message = row?.agentId && !row.gone ? { ...row, agentId: row.agentId } : null;
  const card = message && (await pockonCard(deps, p, message));
  if (!message?.meta || !card) throw new NotFoundError("This no longer waits for an answer", "pockon.card_gone");
  if (card.data.type === "open_app") throw new ForbiddenError("Decide this one in the app", "pockon.open_app");
  const { userId, orgId } = p;
  switch (cardKindOf(message.meta)) {
    case "event": {
      const id = String(message.meta?.calendarProposalId);
      await (yes ? confirmCalendarProposal : dismissCalendarProposal)(deps, userId, orgId, id);
      break;
    }
    case "run": {
      const { id, missionId } = message.meta.missionCommand as { id: string; missionId: string };
      await decideCommand(deps, userId, orgId, missionId, id, yes ? "allow" : "deny");
      break;
    }
    case "settings":
      for (const { id } of await changesFor(deps, p, message.meta))
        await decideProposal(deps.db, userId, orgId, id, yes ? "accept" : "reject", { pubsub: deps.pubsub });
      break;
    default:
      await (yes ? createTeam : denyTeam)(deps, userId, orgId, message.id);
  }
  deps.wake?.();
  return { ok: true as const };
}
