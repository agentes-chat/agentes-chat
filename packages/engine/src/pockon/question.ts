import { and, eq, schema } from "@agenteschat/db";
import type { AppPrincipal } from "../apps/grants";
import { getArtifact } from "../artifacts";
import { recordAudit } from "../audit";
import { answerChoices, getChoices, getPoll, votePoll } from "../blocks";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { appWordsMeta } from "../message-origin";
import { chooseDecision, getMissionRow, missionRole, sendMissionMessage } from "../missions";
import { answerQuestion } from "../questions";
import { askedOnce } from "../surfaces/questions";
import { bytesOf, POCKON_MAX_BYTES, type PockonDeps, type PockonGadget, pockonVia } from "./service";
import { type PockonWhen, pockonClock } from "./when";

type Message = { id: string; meta: Record<string, unknown> | null; body: string };
type Deps = Pick<PockonDeps, "db" | "artifacts">;

/** One question on the gadget: its answers to pick (none: the person says it), and the one the agent suggests. */
interface Asked {
  text: string;
  choices: string[];
  suggested?: number;
}
type Found =
  | { kind: "question"; id: string; why: string; expiresAt: Date | null; questions: [Asked] }
  | { kind: "choices"; id: string; why: string; expiresAt: null; questions: Asked[] }
  | { kind: "decision"; id: string; why: string; expiresAt: null; questions: [Asked]; mission: Mission }
  | { kind: "vote"; id: string; why: string; expiresAt: Date; questions: [Asked]; vote: Vote };
interface Mission {
  id: string;
  title: string;
}
/** How many voted so far, and until when; `many`: it takes more than one answer, so the app shows it. */
interface Vote {
  voted: number;
  until: PockonWhen;
  many: boolean;
}

/** The poll this person has not voted in yet, or null. */
async function openVote(deps: Deps, orgId: string, userId: string, id: string, m: Message, content: PollContent) {
  if (!deps.artifacts) return null;
  const poll = await getPoll(deps.artifacts, userId, orgId, id);
  const until = new Date(poll.closesAt);
  if (poll.closedAt || until <= new Date() || poll.votes.some((v) => v.userId === userId)) return null;
  const clock = await pockonClock(deps.db, orgId, userId);
  return {
    kind: "vote" as const,
    id,
    why: askedOnce(m.body, { id: m.id, title: content.question, options: [] }).text,
    expiresAt: until,
    questions: [{ text: content.question, choices: content.options }] as [Asked],
    vote: {
      voted: new Set(poll.votes.map((v) => v.userId)).size,
      until: clock(until),
      many: content.multiple === true,
    },
  };
}
interface PollContent {
  question: string;
  options: string[];
  multiple?: boolean;
}

/** A decision that holds a mission, when it is this person's to take. */
async function openDecision(deps: Deps, orgId: string, userId: string, m: Message): Promise<Found | null> {
  const d = schema.missionDecisions;
  const ref = m.meta?.missionDecision as { id?: unknown };
  const [row] = await deps.db
    .select()
    .from(d)
    .where(and(eq(d.orgId, orgId), eq(d.id, String(ref.id))));
  const mission = row?.status === "pending" ? await getMissionRow(deps.db, row.missionId) : null;
  if (!row || !mission) return null;
  const role = await missionRole(deps.db, mission, userId);
  if (role !== "owner" && role !== "decide") return null;
  const suggested = row.recommendation ? row.options.indexOf(row.recommendation) : -1;
  return {
    kind: "decision",
    id: row.id,
    why: [row.why, row.impact].filter(Boolean).join("\n"),
    expiresAt: null,
    questions: [{ text: row.question, choices: row.options, ...(suggested >= 0 ? { suggested } : {}) }],
    mission: { id: mission.id, title: mission.title },
  };
}

/** The first choice card or poll on the message that still waits for this person's pick. */
async function openChoices(deps: Deps, orgId: string, userId: string, m: Message): Promise<Found | null> {
  const refs = Array.isArray(m.meta?.artifacts) ? (m.meta.artifacts as { id?: unknown; deleted?: unknown }[]) : [];
  if (!deps.artifacts) return null;
  const answered = new Set<string>();
  for (const ref of refs) {
    if (typeof ref?.id !== "string" || ref.deleted === true) continue;
    const card = await getArtifact(deps.artifacts, { type: "person", userId }, orgId, ref.id).catch(() => null);
    // One the agent already went on from waits for nobody: its words say what it did.
    if (card?.content.kind === "poll") {
      const vote = await openVote(deps, orgId, userId, ref.id, m, card.content);
      if (vote) return vote;
      continue;
    }
    if (card?.content.kind !== "choices" || card.content.goOn) continue;
    const asked = card.content.questions;
    const same = JSON.stringify(asked.map((q) => [q.question, q.options.map((o) => o.label)]));
    if ((await getChoices(deps.artifacts, userId, orgId, ref.id)).answer) {
      answered.add(same);
      continue;
    }
    if (answered.has(same)) continue; // the agent posted it twice: one answer is enough
    const questions = asked.map((q) => {
      const suggested = q.options.findIndex((o) => o.recommended);
      return {
        text: q.question,
        choices: q.options.map((o) => o.label),
        ...(suggested >= 0 ? { suggested } : {}),
      };
    });
    // A line that only asks the card's one question again is not said twice.
    const title = asked.length === 1 ? (asked[0]?.question ?? "") : "";
    const why = title ? askedOnce(m.body, { id: m.id, title, options: [] }).text : m.body;
    return { kind: "choices", id: ref.id, why, expiresAt: null, questions };
  }
  return null;
}

/** What the message asks this person and still waits for: an `ask_user` question or a choice card. */
async function openQuestion(deps: Deps, orgId: string, userId: string, m: Message): Promise<Found | null> {
  const q = schema.agentQuestions;
  if (m.meta?.missionDecision) return openDecision(deps, orgId, userId, m);
  if (typeof m.meta?.questionId !== "string") return openChoices(deps, orgId, userId, m);
  const [row] = await deps.db
    .select()
    .from(q)
    .where(and(eq(q.orgId, orgId), eq(q.id, m.meta.questionId)));
  if (row?.status !== "open" || row.expiresAt <= new Date() || row.kind === "location") return null;
  if (row.requestedForUserId && row.requestedForUserId !== userId) return null;
  const why = typeof m.meta.why === "string" ? m.meta.why : "";
  return {
    kind: "question",
    id: row.id,
    why,
    expiresAt: row.expiresAt,
    questions: [{ text: row.text, choices: row.choices ?? [] }],
  };
}

/** The question as the gadget shows it; null when nothing waits, `open_app` when it is more than one event holds. */
export async function pockonQuestion(deps: Deps, orgId: string, userId: string, m: Message & { agentId: string }) {
  const found = await openQuestion(deps, orgId, userId, m);
  if (!found) return null;
  const { why: text, questions } = found;
  const data = {
    type: "question" as const,
    id: m.id,
    agent: m.agentId,
    text,
    more: false,
    questions,
    ...(found.kind === "decision" ? { mission: found.mission.title.slice(0, 80) } : {}),
    // A vote counts options: words of the person's own answer nothing there.
    ...(found.kind === "vote" ? { vote: { voted: found.vote.voted, until: found.vote.until } } : {}),
  };
  const many = found.kind === "vote" && found.vote.many;
  const fits = !many && bytesOf({ ...data, text: "" }) + 16 <= POCKON_MAX_BYTES;
  return {
    id: found.id,
    data: fits ? data : { type: "open_app" as const, id: m.id, agent: m.agentId, text: "", more: false },
    expiresAt: found.expiresAt,
  };
}

const plain = (s: string) => s.toLocaleLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");

/** The option the person said by its name ("Sim."), or -1: their words go as they are. */
const spoken = (choices: string[], text: string) => {
  const said = plain(text);
  return said ? choices.findIndex((c) => plain(c) === said) : -1;
};

/** The person's answer on the gadget, an option or their words for each question: the app's own call, with its checks. */
export async function answerFromPockon(
  deps: PockonDeps,
  p: AppPrincipal,
  gadget: PockonGadget,
  messageId: string,
  answers: { pick?: number; text?: string }[],
) {
  if (!p.scopes.includes("write")) throw new ForbiddenError("This connection may only read", "pockon.read_only");
  const m = schema.messages;
  const [message] = await deps.db
    .select({
      id: m.id,
      meta: m.meta,
      body: m.body,
      agentId: m.authorAgentId,
      channelId: m.channelId,
      gone: m.deletedAt,
    })
    .from(m)
    .where(and(eq(m.orgId, p.orgId), eq(m.id, messageId)));
  const found = message?.agentId && !message.gone ? await openQuestion(deps, p.orgId, p.userId, message) : null;
  if (!message || !found)
    throw new NotFoundError("This question no longer waits for an answer", "pockon.question_gone");
  if (answers.length !== found.questions.length) throw new ValidationError("One answer for each question");
  const given = found.questions.map((q, i) => {
    const { pick, text = "" } = answers[i] ?? {};
    const at = pick ?? spoken(q.choices, text);
    if (at >= q.choices.length || (at < 0 && (!text.trim() || found.kind === "vote")))
      throw new ValidationError("No such answer");
    return { at, text: text.trim(), choice: q.choices[at] };
  });
  if (found.kind === "question") {
    const [one] = given;
    await answerQuestion(deps, p.userId, p.orgId, found.id, one?.choice ? { choice: one.choice } : { text: one?.text });
  } else if (found.kind === "decision") {
    const [one] = given;
    // Words instead of an option go to who works on the mission: the decision stays open until one is picked.
    if (one?.choice) await chooseDecision(deps, p.userId, p.orgId, found.mission.id, found.id, one.choice);
    else await sendMissionMessage(deps, p.userId, p.orgId, found.mission.id, one?.text ?? "");
  } else if (!deps.artifacts) {
    throw new NotFoundError("Choice card not found");
  } else if (found.kind === "vote") {
    await votePoll({ ...deps.artifacts, ...deps }, p.userId, p.orgId, found.id, [given[0]?.at ?? -1]);
  } else {
    const { message: reply } = await answerChoices({ ...deps.artifacts, ...deps }, p.userId, p.orgId, found.id, {
      // Words instead of an option: the pick past the last one, as the app's "Other answer".
      picks: given.map((g, i) => (g.at < 0 ? (found.questions[i]?.choices.length ?? 0) : g.at)),
      others: given.map((g) => (g.at < 0 ? g.text : null)),
      origin: "mcp",
      meta: { via: pockonVia(p, gadget), ...appWordsMeta(p.scopes) },
    });
    await recordAudit(deps.db, {
      orgId: p.orgId,
      actor: { type: "person", id: p.userId },
      action: "apps.message_sent",
      target: { type: "message", id: reply.id },
      details: { grantId: p.grantId, client: p.app.name, agentId: message.agentId },
      channelId: message.channelId,
    });
  }
  deps.wake?.();
  return { ok: true as const };
}
