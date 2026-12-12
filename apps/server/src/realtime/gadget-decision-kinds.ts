import { type BlobStoreResolver, commandKind, type PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, isNull, schema } from "@agenteschat/db";
import {
  type AgentAppearance,
  type AgentDeletionDeps,
  type AiStatusDeps,
  type ApprovalView,
  type ArtifactDeps,
  afterDeviceAccessDecided,
  agentAiStates,
  answerChoices,
  answerQuestion,
  autoThreadTitle,
  cancelHandoff,
  choicesText,
  chooseDecision,
  confirmCalendarProposal,
  type DashboardDeps,
  decideCommand,
  decideDashboardProposal,
  decideDeviceAccess,
  decideProposal,
  decideTalkAsk,
  decideWorkspaceAction,
  declineSecret,
  dismissCalendarProposal,
  dismissQuestion,
  firstNames,
  getApproval,
  getArtifact,
  getChoices,
  getPoll,
  type HandoffDeps,
  listMissionCommands,
  listProposals,
  listWaiting,
  type MissionDeps,
  type NotificationView,
  readableBody,
  type SandboxDeps,
  settingsCardOf,
  votePoll,
  zoneOf,
} from "@agenteschat/engine";
import { modelInfo } from "@agenteschat/providers";
import { isAccentHex } from "@agenteschat/tokens/accent";
import { domainStatus } from "../http/errors";
import type { DecisionCall, DecisionHandler, DecisionSession, GadgetDecision, GadgetStep } from "./gadget-decisions";
import { gadgetVia, lookOf } from "./gadget-decisions";

/**
 * The decisions a Charm that announces `decisions2` shows beyond a tool's approval and an agent's or team's proposal
 * (ADR 0295): a settings card, a mission's command or decision, a question with
 * choices, a vote, an event to confirm, a board to publish, a device or a talk to allow, and the notices that only
 * say the app is where it is done. Each one is read from what the app reads (a message's `meta`, an inbox row) and
 * answered by the engine call the app's own route makes, as the Charm's person, so nothing the Charm does is more
 * than they could do in the app (a 403 becomes "Você não pode decidir isto. Abra o app.").
 *
 * The server decides what is safe to answer on a screen this small (`mode`, `risk`): never "always", never a
 * command it can't show whole, never a secret, an OAuth, a login or a deletion.
 */

export type KindName =
  | "settings"
  | "mission_command"
  | "mission_decision"
  | "question"
  | "poll"
  | "calendar"
  | "dashboard"
  | "device_access"
  | "talk"
  | "notice";

/** What answering applies: the ids the engine call needs, kept here and never sent. */
export type KindTarget =
  | { t: "settings"; messageId: string | null; proposalIds: string[] }
  | { t: "mission_command"; missionId: string; commandId: string }
  | { t: "mission_decision"; missionId: string; decisionId: string; choices: string[] }
  | { t: "question"; questionId: string; choices: string[] }
  | { t: "location"; questionId: string }
  | { t: "choices"; artifactId: string; counts: number[] }
  | { t: "poll"; artifactId: string; count: number }
  | { t: "calendar"; proposalId: string }
  | { t: "dashboard"; dashboardId: string }
  | { t: "device_access"; requestId: string }
  | { t: "talk"; askId: string }
  | { t: "secret"; requestId: string }
  | { t: "handoff"; handoffId: string }
  | { t: "workspace_action"; messageId: string }
  | { t: "app_only"; what: string; key: string };

/** The kinds of the decisions made here: only a firmware with `decisions2` is shown them (`GadgetDecisionDeps.newKinds`). */
export const NEW_KINDS: ReadonlySet<string> = new Set<KindName>([
  "settings",
  "mission_command",
  "mission_decision",
  "question",
  "poll",
  "calendar",
  "dashboard",
  "device_access",
  "talk",
  "notice",
]);

/** A decision of one of the new kinds: the same object the socket keeps, its target held apart so it never goes out. */
export type KindDecision = GadgetDecision & { kind: KindName };

/** What the builders make: the decision and what answering applies. */
type Raw = GadgetDecision & { kind: KindName; target: KindTarget };

const targets = new WeakMap<GadgetDecision, KindTarget>();
/** Keeps the target apart and gives the decision as the socket holds it. */
const seal = (raw: Raw | null): KindDecision | null => {
  if (!raw) return null;
  const { target, ...decision } = raw;
  targets.set(decision as GadgetDecision, target);
  return decision as KindDecision;
};
export const targetOf = (d: GadgetDecision) => targets.get(d);

/** What the kinds need from the server besides the database: each part is what the app's route builds it from. */
export interface KindsExtras {
  mission?: Omit<MissionDeps, "db" | "pubsub">;
  artifacts?: ArtifactDeps;
  publicUrl?: string;
  /** A workspace's AI answers: whether a "connect an AI" card is still open. */
  aiStatus?: AiStatusDeps;
  /** Dashboards' own deps (the cheap model and the AI check): both optional, as the route has them. */
  boards?: Pick<DashboardDeps, "context" | "ai">;
  handoff?: Omit<HandoffDeps, "db" | "pubsub">;
  /** What posting the person's answer to a choice card takes, as the app's route has it (the judge, the talker). */
  reply?: Pick<Parameters<typeof answerChoices>[0], "judge" | "talker">;
}

export interface KindsContext {
  db: Database;
  pubsub: PubSub;
  userId: string;
  orgId: string;
  extras: KindsExtras;
}

// ── Limits of the screen ─────────────────────────────────────────────────────

const LIMITS = {
  title: 140,
  detail: 400,
  button: 20,
  whyApp: 120,
  where: 80,
  body: 1200,
  line: 60,
  lines: 4,
  option: 24,
};
/** Options one screen holds. */
const MAX_OPTIONS = 4;
/** The most kinds open on one Charm at once: the rest stay in the app (and come when it connects again). */
export const MAX_OPEN_KINDS = 8;

const cut = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`;
};

/** A literal text the Charm pages: only its length is cut, never its lines. */
const literal = (text: string) => (text.length <= LIMITS.body ? text : text.slice(0, LIMITS.body));

const REFUSED = "Você não pode decidir isto. Abra o app.";
const DONE_ELSEWHERE = "Já foi decidido";
const FAILED = "Não deu certo. Abra o app.";

/** What a failed engine call says on the Charm, and whether the decision is over (decided or gone) there. */
export function failureOf(error: unknown): { ok: boolean; text: string } {
  const status = (error as { status?: number }).status;
  if (status === 403) return { ok: false, text: REFUSED };
  if (status === 409 || status === 404) return { ok: true, text: DONE_ELSEWHERE };
  return { ok: false, text: FAILED };
}

/** The mode of a decision only the app can finish: the Charm says why and offers "Entendi". */
const onlyApp = (why: string) => ({ mode: "open_app" as const, why_app: cut(why, LIMITS.whyApp) });

// ── Options (a choice, a question's choices, a vote) ─────────────────────────

/** Options whole, as a numbered list: what the Charm pages in `body`. */
const numbered = (full: string[]) => literal(full.map((o, i) => `${i + 1}. ${o}`).join("\n"));

/**
 * The buttons of a choice: 2 to 4, cut to a button's width. When there are more than the screen holds, or a cut hides
 * what tells two apart, the choice is the app's, and the screen says which of the two it was and lists them all in
 * `body`, so the person knows what waits; when a cut only shortens, the whole options go in `body`.
 */
export function optionsFrame(full: string[]): Pick<GadgetDecision, "options" | "body" | "mode" | "why_app"> {
  const options = full.map((o) => cut(o, LIMITS.option));
  if (full.length < 2) return onlyApp("Sem opções para tocar: responda no app");
  if (full.length > MAX_OPTIONS) return { ...onlyApp(`${full.length} opções: escolha no app`), body: numbered(full) };
  if (new Set(options).size !== options.length)
    return { ...onlyApp("Opções parecidas demais para a tela: escolha no app"), body: numbered(full) };
  const shortened = options.some((o, i) => o !== full[i]);
  return { options, ...(shortened ? { body: numbered(full) } : {}) };
}

// ── The look of an agent, as the `agents` frame draws it ─────────────────────

async function accentOf(db: Database, orgId: string) {
  const [org] = await db
    .select({ accent: schema.organizations.accent })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId));
  return isAccentHex(org?.accent) ? org.accent : null;
}

// ── Settings ────────────────────────────────────────────────────────────────

const FIELD_WORDS: Record<string, string> = {
  model: "Modelo",
  effort: "Esforço",
  ai_account: "Conta de IA",
  budget: "Orçamento",
  owner: "Responsável",
  owner_role: "Cargo responsável",
  audience: "Quem fala com ele",
  channel_add: "Entra no canal",
  channel_remove: "Sai do canal",
  reply_mode: "Como responde",
  skill: "Habilidade",
  name: "Nome",
  look: "Aparência",
  group: "Departamento",
  reports_to: "Responde a",
  handle: "Apelido",
  editors: "Quem edita",
  media_replies: "Figurinhas",
  learns_skills: "Aprende habilidades",
  archive: "Arquivar",
  delete: "Apagar",
};

/** A model dearer than this per million output tokens (US$) asks for care: the screen says "Risco alto". */
const EXPENSIVE_OUTPUT_NANO_PER_TOKEN = 25_000;

const expensive = (model: unknown) => {
  const info = typeof model === "string" ? modelInfo(model) : undefined;
  return !!info && info.prices.output >= EXPENSIVE_OUTPUT_NANO_PER_TOKEN;
};

type Line = schema.ProposedSettingLine;

/** Whether a line asks for care, and whether it is the app's alone (deleting is for good). */
export function settingsRisk(lines: Line[]): { high: boolean; appOnly: boolean } {
  let high = false;
  let appOnly = false;
  for (const l of lines) {
    if (l.field === "delete") appOnly = true;
    if (l.field === "archive" || l.field === "owner" || l.field === "audience") high = true;
    if (l.field === "budget" && l.pausesNow) high = true;
    if (l.field === "model" && expensive(l.to)) high = true;
  }
  return { high, appOnly };
}

const lineWords = (l: Line) => {
  const field = FIELD_WORDS[l.field] ?? l.field;
  if (l.field === "delete" || l.field === "archive") return `${field}: ${l.label?.from ?? ""}`.replace(/: $/, "");
  const from = l.label?.from ?? (typeof l.from === "string" ? l.from : "—");
  const to = l.label?.to ?? (typeof l.to === "string" ? l.to : "");
  return cut(`${field}: ${from} → ${to}`, LIMITS.line);
};

async function settingsDecision(
  ctx: KindsContext,
  messageId: string | null,
  proposalIds: string[],
): Promise<Raw | null> {
  const { db, userId, orgId } = ctx;
  const rows = (await listProposals(db, userId, orgId, { ids: proposalIds })).filter(
    (r) => r.target === "agent_settings" && r.status === "pending" && r.canDecide && (r.settings ?? []).length > 0,
  );
  const first = rows[0];
  if (!first) return null;
  const lines = rows.flatMap((r) => r.settings ?? []);
  const { high, appOnly } = settingsRisk(lines);
  const agentIds = [...new Set(rows.flatMap((r) => (r.agentId ? [r.agentId] : [])))];
  const named = agentIds.length
    ? await db
        .select({ id: schema.agents.id, name: schema.agents.name })
        .from(schema.agents)
        .where(and(eq(schema.agents.orgId, orgId), inArray(schema.agents.id, agentIds)))
    : [];
  const who = named.map((a) => a.name).join(", ") || "o agente";
  const shown = lines.slice(0, MAX_LINES);
  const rest = lines.length - shown.length;
  const texts = shown.map(lineWords);
  const accent = await accentOf(db, orgId);
  const look = lines.find((l) => l.field === "look");
  const frame: Raw = {
    id: messageId ?? first.id,
    kind: "settings",
    agentId: first.proposedByAgentId ?? first.agentId ?? "",
    title: cut(`Mudar ${who}?`, LIMITS.title),
    detail: cut(first.rationale, LIMITS.detail),
    yes: "Aplicar",
    no: "Recusar",
    lines: rest > 0 ? [...texts.slice(0, MAX_LINES - 1), `+${rest + 1} mudanças`] : texts,
    ...(look
      ? { look: lookOf(look.to as AgentAppearance, accent), lookFrom: lookOf(look.from as AgentAppearance, accent) }
      : {}),
    ...(high ? { risk: "high" as const } : {}),
    ...(appOnly ? onlyApp("Apagar um agente é para sempre: confirme no app") : {}),
    target: { t: "settings", messageId, proposalIds: rows.map((r) => r.id) },
  };
  return frame;
}

const MAX_LINES = 4;

// ── Missions ────────────────────────────────────────────────────────────────

/** A command that does what a person should read twice: the screen says "Risco alto" beside it. */
const DANGEROUS =
  /\b(sudo|rm\s+-\w*[rf]|git\s+(push|merge|reset\s+--hard)|deploy|publish|drop\s+(table|database)|mkfs|dd\s+if=)\b/i;

export function commandRisk(tool: string, command: string): boolean {
  if (DANGEROUS.test(command)) return true;
  // A shell line the server can't classify (a pipe, a redirect, a script) is shown with care.
  return tool === "Bash" && (commandKind(command.trim()) ?? commandKind(command.trim(), true)) === null;
}

async function missionOf(db: Database, orgId: string, missionId: string) {
  const [m] = await db
    .select({ id: schema.missions.id, agentId: schema.missions.agentId, title: schema.missions.title })
    .from(schema.missions)
    .where(and(eq(schema.missions.id, missionId), eq(schema.missions.orgId, orgId)));
  return m ?? null;
}

async function missionCommandDecision(ctx: KindsContext, missionId: string, commandId: string): Promise<Raw | null> {
  const { db, userId, orgId } = ctx;
  const mission = await missionOf(db, orgId, missionId);
  if (!mission) return null;
  const { commands } = await listMissionCommands(
    { db, pubsub: ctx.pubsub, ...ctx.extras.mission },
    userId,
    orgId,
    missionId,
  ).catch(() => ({ commands: [] }));
  const c = commands.find((x) => x.id === commandId);
  if (c?.state !== "pending") return null;
  const whole = c.command.length <= LIMITS.body;
  return {
    id: c.id,
    kind: "mission_command",
    agentId: mission.agentId,
    title: c.tool === "Bash" ? "Rodar este comando?" : cut(`Permitir ${c.tool}?`, LIMITS.title),
    detail: "",
    yes: "Rodar",
    no: "Recusar",
    where: cut(`Missão: ${mission.title}`, LIMITS.where),
    // The literal command, whole: a person never says yes to what they didn't read.
    body: literal(c.command),
    ...(commandRisk(c.tool, c.command) || !whole ? { risk: "high" as const } : {}),
    ...(whole ? {} : onlyApp("O comando é longo demais para ler inteiro aqui")),
    expiresAt: c.expiresAt,
    target: { t: "mission_command", missionId, commandId },
  };
}

async function missionDecisionOf(ctx: KindsContext, missionId: string, decisionId: string): Promise<Raw | null> {
  const { db, orgId } = ctx;
  const [d] = await db
    .select()
    .from(schema.missionDecisions)
    .where(
      and(
        eq(schema.missionDecisions.id, decisionId),
        eq(schema.missionDecisions.missionId, missionId),
        eq(schema.missionDecisions.orgId, orgId),
      ),
    );
  if (d?.status !== "pending") return null;
  const mission = await missionOf(db, orgId, missionId);
  if (!mission) return null;
  const marked = d.recommendation ? d.options.indexOf(d.recommendation) : -1;
  return {
    id: d.id,
    kind: "mission_decision",
    agentId: mission.agentId,
    title: cut(d.question, LIMITS.title),
    detail: cut([d.why, d.impact].filter(Boolean).join(" · "), LIMITS.detail),
    yes: "Escolher",
    no: "Agora não",
    where: cut(`Missão: ${mission.title}`, LIMITS.where),
    ...(d.recommendation ? { lines: [cut(`Recomendo: ${d.recommendation}`, LIMITS.line)] } : {}),
    ...optionsFrame(d.options),
    target: { t: "mission_decision", missionId, decisionId, choices: d.options },
    // `marked` stays for the tests: the option the agent recommends is first in the list the person reads.
    ...(marked >= 0 ? {} : {}),
  };
}

// ── Questions and votes ─────────────────────────────────────────────────────

async function questionDecision(ctx: KindsContext, questionId: string): Promise<Raw | null> {
  const { db, userId, orgId } = ctx;
  const [q] = await db
    .select()
    .from(schema.agentQuestions)
    .where(and(eq(schema.agentQuestions.id, questionId), eq(schema.agentQuestions.orgId, orgId)));
  if (q?.status !== "open" || q.expiresAt <= new Date()) return null;
  if (q.requestedForUserId && q.requestedForUserId !== userId) return null;
  // A location is shared from the app, which reads it from the phone or the browser; declining is safe here.
  if (q.kind === "location")
    return {
      id: q.messageId ?? q.id,
      kind: "notice",
      agentId: q.agentId,
      title: "Pede sua localização",
      detail: cut(q.text, LIMITS.detail),
      yes: "Entendi",
      no: "Recusar",
      mode: "refuse_only",
      why_app: "Compartilhar a localização é no app, que a lê do celular ou do navegador",
      expiresAt: q.expiresAt.toISOString(),
      target: { t: "location", questionId: q.id },
    };
  const long = q.text.length > LIMITS.title;
  // A question with no choices is answered in words: the screen has no keyboard.
  if (!q.choices || q.choices.length === 0)
    return {
      id: q.messageId ?? q.id,
      kind: "question",
      agentId: q.agentId,
      title: cut(q.text, LIMITS.title),
      detail: "",
      yes: "Entendi",
      no: "Agora não",
      ...onlyApp("Pede uma resposta escrita: responda no app"),
      ...(long ? { body: literal(q.text) } : {}),
      expiresAt: q.expiresAt.toISOString(),
      target: { t: "question", questionId: q.id, choices: [] },
    };
  const options = optionsFrame(q.choices);
  return {
    id: q.messageId ?? q.id,
    kind: "question",
    agentId: q.agentId,
    title: cut(q.text, LIMITS.title),
    detail: "",
    yes: "Responder",
    no: "Agora não",
    ...options,
    ...(long ? { body: literal(`${q.text}${options.body ? `\n\n${options.body}` : ""}`) } : {}),
    expiresAt: q.expiresAt.toISOString(),
    target: { t: "question", questionId: q.id, choices: q.choices },
  };
}

async function pollDecision(ctx: KindsContext, artifactId: string): Promise<Raw | null> {
  const { db, userId, orgId } = ctx;
  const deps = ctx.extras.artifacts;
  if (!deps) return null;
  const card = await getArtifact(deps, { type: "person", userId }, orgId, artifactId).catch(() => null);
  if (card?.content.kind !== "poll") return null;
  const poll = await getPoll(deps, userId, orgId, artifactId).catch(() => null);
  if (!poll || poll.closedAt || new Date(poll.closesAt) <= new Date()) return null;
  if (poll.votes.some((v) => v.userId === userId)) return null;
  const [row] = await db
    .select({ createdById: schema.artifacts.createdById })
    .from(schema.artifacts)
    .where(eq(schema.artifacts.id, artifactId));
  const { question, options, multiple } = card.content;
  return {
    id: artifactId,
    kind: "poll",
    agentId: row?.createdById ?? "",
    title: cut(question, LIMITS.title),
    detail: "",
    yes: "Votar",
    no: "Agora não",
    ...(multiple ? onlyApp("Esta votação aceita mais de uma opção: vote no app") : optionsFrame(options)),
    expiresAt: poll.closesAt,
    target: { t: "poll", artifactId, count: options.length },
  };
}

/** The most questions a quick reply holds: as many as a choice card can ask (`ask_choices`). */
export const MAX_STEPS = 5;

/**
 * A choice card's questions as a quick reply (contract "Respostas rápidas"): one step a question, each with its two to
 * four options as one question alone has them (`optionsFrame`). A question the screen can't hold (more options, ones
 * too alike) keeps the whole card in the app, and `why` says which one and why. A choice card never asks for words:
 * writing instead of picking ("Outra resposta") is the app's, and nothing here needs it.
 */
export function stepsOf(
  questions: { question: string; options: { label: string }[] }[],
): { steps: GadgetStep[] } | { why: string } {
  if (questions.length > MAX_STEPS) return { why: `${questions.length} perguntas: responda no app` };
  const steps: GadgetStep[] = [];
  for (const [i, q] of questions.entries()) {
    const frame = optionsFrame(q.options.map((o) => o.label));
    if (frame.mode || !frame.options) return { why: `Pergunta ${i + 1}: ${frame.why_app ?? "responda no app"}` };
    steps.push({ title: cut(q.question, LIMITS.title), options: frame.options });
  }
  return { steps };
}

/**
 * A choice card (`ask_choices`) not answered yet: one question of 2 to 4 options is answered here, its pick sent as
 * the person's reply as the app's card sends it. Several questions are a quick reply (`steps`) to a firmware that
 * answers one after the other; to the others, and when one of them doesn't fit the screen, they are the app's: the
 * screen says why and lists what is asked, so the person knows what waits.
 */
async function choicesDecision(ctx: KindsContext, artifactId: string): Promise<Raw | null> {
  const { db, userId, orgId } = ctx;
  const deps = ctx.extras.artifacts;
  if (!deps) return null;
  const card = await getArtifact(deps, { type: "person", userId }, orgId, artifactId).catch(() => null);
  if (card?.content.kind !== "choices") return null;
  const view = await getChoices(deps, userId, orgId, artifactId).catch(() => null);
  if (!view || view.answer) return null;
  const [row] = await db
    .select({ createdById: schema.artifacts.createdById })
    .from(schema.artifacts)
    .where(eq(schema.artifacts.id, artifactId));
  const { questions } = card.content;
  const [only] = questions;
  if (!only) return null;
  const base = {
    id: artifactId,
    kind: "question" as const,
    agentId: row?.createdById ?? "",
    detail: "",
    yes: "Responder",
    no: "Agora não",
    target: { t: "choices" as const, artifactId, counts: questions.map((q) => q.options.length) },
  };
  if (questions.length > 1) {
    const quick = stepsOf(questions);
    return {
      ...base,
      title: cut(card.title || only.question, LIMITS.title),
      yes: "Entendi",
      // A firmware that answers quick replies is sent `steps`; this is what every other one shows.
      ...onlyApp(
        "steps" in quick
          ? `${questions.length} perguntas em sequência: atualize o Charm para responder nele, ou responda no app`
          : quick.why,
      ),
      lines: questions.slice(0, LIMITS.lines).map((q, i) => cut(`${i + 1}. ${q.question}`, LIMITS.line)),
      body: literal(choicesText(questions)),
      ...("steps" in quick ? { steps: quick.steps } : {}),
    };
  }
  const frame = optionsFrame(only.options.map((o) => o.label));
  const described = only.options.some((o) => o.description);
  return {
    ...base,
    title: cut(only.question, LIMITS.title),
    ...frame,
    ...(frame.mode ? { yes: "Entendi" } : {}),
    // What each option means goes with it: the buttons hold only the labels.
    ...(described || only.question.length > LIMITS.title ? { body: literal(choicesText(questions)) } : {}),
  };
}

// ── Calendar ────────────────────────────────────────────────────────────────

async function calendarDecision(ctx: KindsContext, proposalId: string): Promise<Raw | null> {
  const { db, userId, orgId } = ctx;
  const [p] = await db
    .select()
    .from(schema.calendarProposals)
    .where(and(eq(schema.calendarProposals.id, proposalId), eq(schema.calendarProposals.orgId, orgId)));
  // Only who asked decides from the Charm, as the outside chats do: an admin does it in the app.
  if (p?.status !== "pending" || p.requesterUserId !== userId) return null;
  const zone = await zoneOf(db, orgId, userId);
  const day = new Intl.DateTimeFormat("pt-BR", { timeZone: zone, weekday: "short", day: "numeric", month: "short" });
  const hour = new Intl.DateTimeFormat("pt-BR", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
  const people = p.participants.filter((a) => a.type === "person").map((a) => a.id);
  const bots = p.participants.filter((a) => a.type === "agent").map((a) => a.id);
  const [users, agents] = await Promise.all([
    people.length
      ? db.select({ name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, people))
      : [],
    bots.length
      ? db
          .select({ name: schema.agents.name })
          .from(schema.agents)
          .where(and(eq(schema.agents.orgId, orgId), inArray(schema.agents.id, bots)))
      : [],
  ]);
  const names = [...users, ...agents].map((n) => n.name);
  const lines = [
    cut(p.title, LIMITS.line),
    cut(day.format(p.startAt), LIMITS.line),
    cut(`${hour.format(p.startAt)} às ${hour.format(p.endAt)}`, LIMITS.line),
    ...(names.length > 0 ? [cut(`Com ${names.join(", ")}`, LIMITS.line)] : []),
  ];
  return {
    id: p.messageId ?? p.id,
    kind: "calendar",
    agentId: p.agentId,
    title: "Marcar na agenda?",
    detail: cut(p.note || p.description, LIMITS.detail),
    yes: "Confirmar",
    no: "Dispensar",
    lines,
    target: { t: "calendar", proposalId: p.id },
  };
}

// ── A board to publish ──────────────────────────────────────────────────────

async function dashboardDecision(ctx: KindsContext, dashboardId: string): Promise<Raw | null> {
  const { db, userId, orgId } = ctx;
  const [board] = await db
    .select()
    .from(schema.dashboards)
    .where(
      and(
        eq(schema.dashboards.id, dashboardId),
        eq(schema.dashboards.orgId, orgId),
        isNull(schema.dashboards.deletedAt),
      ),
    );
  const proposal = board?.proposal;
  if (!board || !proposal || board.ownerUserId !== userId) return null;
  const roles = proposal.roleIds.length
    ? await db
        .select({ name: schema.orgRoles.name })
        .from(schema.orgRoles)
        .where(and(eq(schema.orgRoles.orgId, orgId), inArray(schema.orgRoles.id, proposal.roleIds)))
    : [];
  const who = proposal.audience === "workspace" ? "Para toda a equipe" : `Para: ${roles.map((r) => r.name).join(", ")}`;
  return {
    id: `dashboard:${board.id}:${proposal.at}`,
    kind: "dashboard",
    agentId: proposal.agentId,
    title: cut(`Publicar o painel ${board.title}?`, LIMITS.title),
    detail: cut(proposal.why, LIMITS.detail),
    yes: "Publicar",
    no: "Manter",
    lines: [cut(who, LIMITS.line)],
    target: { t: "dashboard", dashboardId },
  };
}

// ── A device or a talk someone asks of this person ──────────────────────────

async function deviceDecision(ctx: KindsContext, requestId: string, label: string): Promise<Raw | null> {
  const { db, orgId } = ctx;
  const [r] = await db
    .select()
    .from(schema.deviceAccessRequests)
    .where(and(eq(schema.deviceAccessRequests.id, requestId), eq(schema.deviceAccessRequests.orgId, orgId)));
  if (r?.status !== "pending" || r.expiresAt <= new Date() || !r.agentId) return null;
  const [agent] = await db
    .select({ name: schema.agents.name })
    .from(schema.agents)
    .where(eq(schema.agents.id, r.agentId));
  return {
    id: r.id,
    kind: "device_access",
    agentId: r.agentId,
    title: cut(`Deixar ${agent?.name ?? "um agente"} usar ${label || "o aparelho"}?`, LIMITS.title),
    detail: cut(r.reason, LIMITS.detail),
    yes: "Uma vez",
    no: "Não",
    where: label ? cut(label, LIMITS.where) : undefined,
    expiresAt: r.expiresAt.toISOString(),
    target: { t: "device_access", requestId: r.id },
  };
}

async function talkDecision(ctx: KindsContext, askId: string): Promise<Raw | null> {
  const { db, orgId } = ctx;
  const [ask] = await db
    .select()
    .from(schema.agentTalkAsks)
    .where(and(eq(schema.agentTalkAsks.id, askId), eq(schema.agentTalkAsks.orgId, orgId)));
  if (ask?.status !== "pending") return null;
  const [agent] = await db
    .select({ name: schema.agents.name })
    .from(schema.agents)
    .where(eq(schema.agents.id, ask.agentId));
  const names = await firstNames(db, [ask.requesterUserId]);
  return {
    id: ask.id,
    kind: "talk",
    agentId: ask.agentId,
    title: cut(
      `Deixar ${names.get(ask.requesterUserId) ?? "alguém"} falar com ${agent?.name ?? "o agente"}?`,
      LIMITS.title,
    ),
    detail: "",
    yes: "Uma vez",
    no: "Não",
    target: { t: "talk", askId: ask.id },
  };
}

// ── Notices: what only the app finishes ─────────────────────────────────────

async function secretNotice(ctx: KindsContext, by: { id: string } | { messageId: string }): Promise<Raw | null> {
  const { db, userId, orgId } = ctx;
  const [r] = await db
    .select()
    .from(schema.secretRequests)
    .where(
      and(
        eq(schema.secretRequests.orgId, orgId),
        "id" in by ? eq(schema.secretRequests.id, by.id) : eq(schema.secretRequests.messageId, by.messageId),
      ),
    );
  if (r?.status !== "pending" || r.requestedForUserId !== userId) return null;
  return {
    id: r.id,
    kind: "notice",
    agentId: r.agentId,
    title: cut(`Pede um segredo: ${r.label ?? r.name}`, LIMITS.title),
    detail: cut(r.purpose, LIMITS.detail),
    yes: "Entendi",
    no: "Recusar",
    // Typed in the app, where it is sealed: here it can only be refused.
    mode: "refuse_only",
    why_app: "Precisa digitar a chave no app",
    expiresAt: r.expiresAt.toISOString(),
    target: { t: "secret", requestId: r.id },
  };
}

async function handoffNotice(ctx: KindsContext, handoffId: string): Promise<Raw | null> {
  const { db, userId, orgId } = ctx;
  const [h] = await db
    .select()
    .from(schema.browserHandoffs)
    .where(and(eq(schema.browserHandoffs.id, handoffId), eq(schema.browserHandoffs.orgId, orgId)));
  if (h?.status !== "pending" || h.kind !== "ask" || h.requestedForUserId !== userId) return null;
  const desktop = h.screen === "desktop";
  return {
    id: h.id,
    kind: "notice",
    agentId: h.agentId,
    title: desktop ? "Precisa de você no computador" : "Precisa de você no navegador",
    detail: cut(h.instructions, LIMITS.detail),
    yes: "Entendi",
    no: "Cancelar",
    // The page is opened and driven in the app; cancelling is the one thing that is safe here.
    mode: "refuse_only",
    why_app: desktop ? "Só dá para ajudar no app, na tela do computador" : "Só dá para ajudar no app, no navegador",
    expiresAt: h.expiresAt.toISOString(),
    target: { t: "handoff", handoffId: h.id },
  };
}

/** The app's own cards that the Charm only points to: its connection, its login, a change to the workspace. */
async function cardNotice(
  ctx: KindsContext,
  messageId: string,
  agentId: string,
  meta: Record<string, unknown> | null | undefined,
): Promise<Raw | null> {
  const card = meta?.actionCard as { kind?: string; [key: string]: unknown } | undefined;
  if (!card) return null;
  const { userId } = ctx;
  const mine = card.forUserId === undefined || card.forUserId === null || card.forUserId === userId;
  if (card.kind === "connect_app") {
    if (card.connectedAt || card.connectionId || !mine) return null;
    return {
      id: messageId,
      kind: "notice",
      agentId,
      title: cut(`Conectar ${(card.connector as string) || "um app"}?`, LIMITS.title),
      detail: cut(String(card.why ?? ""), LIMITS.detail),
      yes: "Entendi",
      no: "Agora não",
      ...onlyApp("Conectar pede entrar na conta do app, no app"),
      target: { t: "app_only", what: "connect_app", key: messageId },
    };
  }
  if (card.kind === "connect_ai") {
    const ids = Array.isArray(card.agentIds) ? (card.agentIds as string[]) : [];
    if (!mine || ids.length === 0 || !ctx.extras.aiStatus) return null;
    const states = await agentAiStates(ctx.extras.aiStatus, ctx.orgId, ids);
    if (![...states.values()].some((s) => s.state === "no_ai")) return null;
    return {
      id: messageId,
      kind: "notice",
      agentId,
      title: "Conectar uma IA",
      detail: cut(String(card.why ?? ""), LIMITS.detail),
      yes: "Entendi",
      no: "Agora não",
      ...onlyApp("Entrar na conta da IA é no app"),
      target: { t: "app_only", what: "connect_ai", key: messageId },
    };
  }
  if (card.kind === "workspace_action") {
    const params = card.params as { why?: string; words?: Record<string, string> } | undefined;
    if (card.state !== "pending" || !mine) return null;
    return {
      id: messageId,
      kind: "notice",
      agentId,
      title: cut(Object.values(params?.words ?? {})[0] ?? "Uma mudança no workspace", LIMITS.title),
      detail: cut(params?.why ?? "", LIMITS.detail),
      yes: "Entendi",
      no: "Descartar",
      // Applying a change to the workspace is read whole in the app (a delete, an invite's addresses); dismissing is safe.
      mode: "refuse_only",
      why_app: "Para aplicar, leia tudo no app",
      target: { t: "workspace_action", messageId },
    };
  }
  return null;
}

// ── From a message of an agent ──────────────────────────────────────────────

/**
 * The votes and choice cards a message carries, in its order. Its `meta.artifacts` names each card by id (with its
 * version and title, never its kind), so the kind is read from the card itself, as the outside chats read it.
 */
async function asksOf(ctx: KindsContext, refs: unknown): Promise<{ id: string; kind: "poll" | "choices" }[]> {
  const ids = Array.isArray(refs)
    ? (refs as { id?: unknown; deleted?: unknown }[]).flatMap((r) =>
        typeof r?.id === "string" && r.deleted !== true ? [r.id] : [],
      )
    : [];
  if (ids.length === 0) return [];
  const rows = await ctx.db
    .select({ id: schema.artifacts.id, kind: schema.artifacts.kind })
    .from(schema.artifacts)
    .where(
      and(
        eq(schema.artifacts.orgId, ctx.orgId),
        inArray(schema.artifacts.id, ids),
        inArray(schema.artifacts.kind, ["poll", "choices"]),
        isNull(schema.artifacts.deletedAt),
      ),
    );
  return ids.flatMap((id) => {
    const row = rows.find((r) => r.id === id);
    return row ? [{ id, kind: row.kind === "poll" ? ("poll" as const) : ("choices" as const) }] : [];
  });
}

/**
 * What a message of an agent waits on from this person, in the new kinds (a card's `meta`): its decisions, none when
 * the message asks nothing of them or asks it as an old kind (`decisionOfCard` answers those).
 */
export async function kindsOfMessage(
  ctx: KindsContext,
  message: { id: string; authorAgentId: string | null; meta: Record<string, unknown> | null },
): Promise<KindDecision[]> {
  const meta = message.meta;
  if (!meta) return [];
  const out: (Raw | null)[] = [];
  const settings = settingsCardOf(meta);
  if (settings) out.push(await settingsDecision(ctx, message.id, settings.proposalIds));
  const command = meta.missionCommand as { id?: string; missionId?: string } | undefined;
  if (command?.id && command.missionId) out.push(await missionCommandDecision(ctx, command.missionId, command.id));
  const choice = meta.missionDecision as { id?: string; missionId?: string } | undefined;
  if (choice?.id && choice.missionId) out.push(await missionDecisionOf(ctx, choice.missionId, choice.id));
  if (typeof meta.questionId === "string") out.push(await questionDecision(ctx, meta.questionId));
  if (typeof meta.calendarProposalId === "string") out.push(await calendarDecision(ctx, meta.calendarProposalId));
  for (const card of await asksOf(ctx, meta.artifacts)) {
    out.push(await (card.kind === "poll" ? pollDecision(ctx, card.id) : choicesDecision(ctx, card.id)));
  }
  if (meta.secretRequest) out.push(await secretNotice(ctx, { messageId: message.id }));
  const handoff = meta.browserHandoff as { handoffId?: string; id?: string } | undefined;
  const handoffId = handoff?.handoffId ?? handoff?.id;
  if (handoffId) out.push(await handoffNotice(ctx, handoffId));
  if (message.authorAgentId) out.push(await cardNotice(ctx, message.id, message.authorAgentId, meta));
  return out.flatMap((r) => seal(r) ?? []);
}

// ── From the inbox: what waits on this person wherever it was asked ─────────

/**
 * What an inbox row ("Esperando você") waits on, in the new kinds, whether or not the conversation it came from is
 * one the Charm holds. `own` makes the decisions of the old kinds, which the socket knows how to word.
 */
export async function kindsOfWaiting(
  ctx: KindsContext,
  n: Pick<NotificationView, "kind" | "source">,
  own: {
    approval: (approvalId: string) => Promise<GadgetDecision | null>;
    message: (messageId: string) => Promise<GadgetDecision[]>;
  },
): Promise<GadgetDecision[]> {
  const s = n.source;
  const one = async (d: Promise<Raw | GadgetDecision | null>): Promise<GadgetDecision[]> => {
    const got = await d.catch(() => null);
    if (!got) return [];
    const sealed = "target" in got ? seal(got as Raw) : got;
    return sealed ? [sealed] : [];
  };
  switch (n.kind) {
    case "approval":
      return s.approvalId ? one(own.approval(s.approvalId)) : [];
    case "agent_question":
      return s.questionId ? one(questionDecision(ctx, s.questionId)) : [];
    case "secret_request":
      return s.messageId ? one(secretNotice(ctx, { messageId: s.messageId })) : [];
    case "browser_handoff":
      return s.handoffId ? one(handoffNotice(ctx, s.handoffId)) : [];
    case "dashboard_proposal":
      return s.dashboardId ? one(dashboardDecision(ctx, s.dashboardId)) : [];
    case "talk_request":
      return s.requestId ? one(talkDecision(ctx, s.requestId)) : [];
    case "device.access_request":
      return s.requestId ? one(deviceDecision(ctx, s.requestId, s.label ?? "")) : [];
    case "change_request": {
      // A settings row asked of this person: the whole card, as the conversation shows it.
      if (s.proposalId && !s.messageId) return one(settingsDecision(ctx, null, [s.proposalId]));
      return s.messageId ? await own.message(s.messageId).catch(() => []) : [];
    }
    default:
      return [];
  }
}

/** The most waiting rows a Charm is told of when it connects, and how far back: older ones are the app's. */
export const WAITING_RESEND = { max: 4, withinMs: 24 * 3600_000 };

/**
 * The inbox rows a Charm may be told of as it connects: this person's waiting ones from the last day, newest first.
 * The socket tells the few newest of them that are the Charm's (`WAITING_RESEND.max`).
 */
export async function waitingToResend(ctx: KindsContext, now = new Date()) {
  const { items } = await listWaiting({ db: ctx.db, pubsub: ctx.pubsub }, ctx.userId, ctx.orgId);
  const recent = items.filter((i) => now.getTime() - Date.parse(i.since) <= WAITING_RESEND.withinMs);
  return recent.reverse().map((i) => ({ id: i.id, kind: i.kind, source: i.source, since: i.since }));
}

/**
 * Where a request asked in a thread waits, for the Charm's `where` (ADR 0295): "Thread: <its title>", the title the
 * app shows (a person's or a model's, else its first message's words). Null when it is no thread.
 */
export async function threadWhere(db: Database, orgId: string, threadId: string | null | undefined) {
  if (!threadId) return null;
  const [row] = await db
    .select({ title: schema.threads.title })
    .from(schema.threads)
    .where(and(eq(schema.threads.orgId, orgId), eq(schema.threads.rootMessageId, threadId)));
  let title = row?.title?.trim() ?? "";
  if (!title) {
    const [root] = await db
      .select({ body: schema.messages.body, meta: schema.messages.meta })
      .from(schema.messages)
      .where(and(eq(schema.messages.orgId, orgId), eq(schema.messages.id, threadId)));
    title = root ? autoThreadTitle(readableBody(root.body, root.meta)) : "";
  }
  return cut(`Thread: ${title || "sem título"}`, LIMITS.where);
}

/**
 * A decision asked in a thread says which (`threadWhere`), unless it already says where it runs. A new kind's copy
 * keeps its target: answering it on the Charm acts on the card where it is.
 */
export const placed = (d: GadgetDecision, where: string | null): GadgetDecision => {
  if (!where || d.where) return d;
  const copy = { ...d, where };
  const target = targets.get(d);
  if (target) targets.set(copy, target);
  return copy;
};

/** A mission's card that needs this person, announced on their channel (`mission.needs_you`). */
export async function kindsOfMissionEvent(
  ctx: KindsContext,
  event: { missionId?: unknown; promptId?: unknown; decisionId?: unknown },
): Promise<KindDecision[]> {
  if (typeof event.missionId !== "string") return [];
  const got =
    typeof event.promptId === "string"
      ? await missionCommandDecision(ctx, event.missionId, event.promptId)
      : typeof event.decisionId === "string"
        ? await missionDecisionOf(ctx, event.missionId, event.decisionId)
        : null;
  const sealed = seal(got);
  return sealed ? [sealed] : [];
}

/** Whether a decision of the new kinds still waits (decided in the app, expired or gone: no). Unknown: it does. */
export async function stillOpen(ctx: KindsContext, d: GadgetDecision): Promise<boolean> {
  const t = targetOf(d);
  if (!t) return true;
  const read = async (): Promise<unknown> => {
    switch (t.t) {
      case "settings":
        return settingsDecision(ctx, t.messageId, t.proposalIds);
      case "mission_command":
        return missionCommandDecision(ctx, t.missionId, t.commandId);
      case "mission_decision":
        return missionDecisionOf(ctx, t.missionId, t.decisionId);
      case "question":
      case "location":
        return questionDecision(ctx, t.questionId);
      case "choices":
        return choicesDecision(ctx, t.artifactId);
      case "poll":
        return pollDecision(ctx, t.artifactId);
      case "calendar":
        return calendarDecision(ctx, t.proposalId);
      case "dashboard":
        return dashboardDecision(ctx, t.dashboardId);
      case "device_access":
        return deviceDecision(ctx, t.requestId, d.where ?? "");
      case "talk":
        return talkDecision(ctx, t.askId);
      case "secret":
        return secretNotice(ctx, { id: t.requestId });
      case "handoff":
        return handoffNotice(ctx, t.handoffId);
      case "workspace_action":
        return pendingCard(ctx, t.messageId);
      case "app_only":
        return pendingCard(ctx, t.key);
    }
  };
  return (await read().catch(() => true)) !== null;
}

/** A card the Charm only points to: still there while its message's card is pending. */
async function pendingCard(ctx: KindsContext, messageId: string) {
  const [m] = await ctx.db
    .select({ authorAgentId: schema.messages.authorAgentId, meta: schema.messages.meta })
    .from(schema.messages)
    .where(and(eq(schema.messages.id, messageId), eq(schema.messages.orgId, ctx.orgId)));
  if (!m?.authorAgentId) return null;
  return cardNotice(ctx, messageId, m.authorAgentId, m.meta);
}

// ── Answering ───────────────────────────────────────────────────────────────

/** An error the socket words by its HTTP `status` (`GadgetDecisionDeps.handlers`). */
const refusal = (status: number, message: string) => Object.assign(new Error(message), { status });

/** The pieces an answer applies with, as the app's routes build them. */
export interface KindsApply {
  /** What deleting an agent from a settings card stops: its computer's work, its routines' mail. */
  deletion?: Omit<AgentDeletionDeps, "db" | "pubsub">;
  /** Where a settings card's files are kept. */
  blobs?: BlobStoreResolver;
  /** The code environment a declined secret request's waiting computer work is told through. */
  sandbox?: SandboxDeps | null;
}

/**
 * What an answer does for each new kind: the app's own route call, as the Charm's person. The socket has already
 * refused what the screen didn't offer (`open_app`, a `refuse_only` yes, a choice outside `options`) and handles
 * "seen"; never "always", never a command it couldn't show whole.
 */
export function createKindHandler(
  contextOf: (call: DecisionCall) => KindsContext,
  apply: () => KindsApply,
): DecisionHandler {
  return async (call, d, answer) => {
    const ctx = contextOf(call);
    const { db, pubsub, userId, orgId } = ctx;
    const t = targetOf(d);
    if (!t) throw refusal(404, "unknown decision");
    const yes = "yes" in answer && answer.yes;
    const choice = "choice" in answer ? answer.choice : null;
    switch (t.t) {
      case "settings":
        return applySettings(ctx, t, yes, apply());
      case "mission_command":
        await decideCommand(
          { db, pubsub, ...ctx.extras.mission },
          userId,
          orgId,
          t.missionId,
          t.commandId,
          yes ? "allow" : "deny",
        );
        return yes ? "Liberado" : "Recusado";
      case "mission_decision": {
        const option = choice === null ? undefined : t.choices[choice];
        if (option === undefined) throw refusal(400, "no such option");
        await chooseDecision({ db, pubsub, ...ctx.extras.mission }, userId, orgId, t.missionId, t.decisionId, option);
        return "Escolhido";
      }
      case "question": {
        const picked = choice === null ? undefined : t.choices[choice];
        if (picked === undefined) throw refusal(400, "no such option");
        await answerQuestion({ db, pubsub }, userId, orgId, t.questionId, { choice: picked });
        return "Respondido";
      }
      case "location":
        // Only "Recusar" reaches here (`refuse_only`): the app's Decline, which skips the question.
        await dismissQuestion({ db, pubsub }, userId, orgId, t.questionId);
        return "Recusado";
      case "choices": {
        // One pick for each question: a quick reply's `choices`, or the one `choice` of a card that asks one.
        const picks = "choices" in answer ? answer.choices : choice === null ? [] : [choice];
        const fits = picks.length === t.counts.length && picks.every((p, i) => p >= 0 && p < (t.counts[i] ?? 0));
        if (!fits || !ctx.extras.artifacts) throw refusal(400, "no such option");
        await answerChoices({ ...ctx.extras.artifacts, ...ctx.extras.reply, pubsub }, userId, orgId, t.artifactId, {
          picks,
          // Sent from the Charm, as what the person says there: the agent's reply is heard on it.
          via: gadgetVia(call.gadget.id),
        });
        return "Respondido";
      }
      case "poll": {
        if (choice === null || choice >= t.count || !ctx.extras.artifacts) throw refusal(400, "no such option");
        await votePoll({ ...ctx.extras.artifacts, pubsub }, userId, orgId, t.artifactId, [choice]);
        return "Voto enviado";
      }
      case "calendar": {
        const deps = { db, pubsub, publicUrl: ctx.extras.publicUrl };
        if (yes) await confirmCalendarProposal(deps, userId, orgId, t.proposalId);
        else await dismissCalendarProposal(deps, userId, orgId, t.proposalId);
        return yes ? "Marcado" : "Dispensado";
      }
      case "dashboard": {
        const deps: DashboardDeps = { db, pubsub, ...ctx.extras.boards };
        await decideDashboardProposal(deps, userId, orgId, t.dashboardId, yes ? "publish" : "keep");
        return yes ? "Publicado" : "Mantido só com você";
      }
      case "device_access": {
        const decided = await decideDeviceAccess({ db, pubsub }, userId, orgId, t.requestId, yes ? "once" : "no");
        const owner = (await firstNames(db, [userId])).get(userId) ?? "The owner";
        await afterDeviceAccessDecided({ db, pubsub }, orgId, decided, owner);
        return yes ? "Liberado uma vez" : "Recusado";
      }
      case "talk":
        await decideTalkAsk({ db, pubsub }, userId, orgId, t.askId, yes ? "once" : "denied");
        return yes ? "Liberado uma vez" : "Recusado";
      case "secret":
        await declineSecret({ db, pubsub, sandbox: apply().sandbox ?? null }, userId, orgId, t.requestId);
        return "Recusado";
      case "handoff":
        await cancelHandoff({ db, pubsub, ...ctx.extras.handoff }, userId, orgId, t.handoffId);
        return "Cancelado";
      case "workspace_action":
        await decideWorkspaceAction({ db, pubsub }, userId, orgId, t.messageId, "dismiss");
        return "Descartado";
      case "app_only":
        throw refusal(403, "only in the app");
    }
  };
}

/**
 * A settings card's answer: each row is decided on its own, as the app's buttons do. A row someone else must decide
 * (a 403 now) or one decided elsewhere doesn't stop the others, and the words say how it came out.
 */
async function applySettings(
  ctx: KindsContext,
  t: Extract<KindTarget, { t: "settings" }>,
  yes: boolean,
  apply: KindsApply,
): Promise<string> {
  const { db, pubsub, userId, orgId } = ctx;
  let done = 0;
  let refused = 0;
  for (const id of t.proposalIds) {
    try {
      await decideProposal(db, userId, orgId, id, yes ? "accept" : "reject", {
        pubsub,
        deletion: apply.deletion,
        blobs: apply.blobs,
      });
      done++;
    } catch (error) {
      const status = domainStatus(error);
      if (status === 403) refused++;
      // Decided already or gone: nothing left to apply for this one.
      else if (status !== 409 && status !== 404) throw error;
    }
  }
  const total = t.proposalIds.length;
  const word = yes ? "Aplicado" : "Recusado";
  if (done === total) return word;
  if (done > 0)
    return `${word}: ${done} de ${total}. ${refused > 0 ? "O resto é de outra pessoa: abra o app." : "O resto: abra o app."}`;
  if (refused > 0) throw refusal(403, "not yours to decide");
  throw refusal(409, "already decided");
}

// ── Where they come from: the socket's flows ────────────────────────────────

export interface KindFlowsDeps<W, S extends DecisionSession> {
  db: Database;
  pubsub: PubSub;
  log: { warn(msg: string, data?: object): void };
  /** What the engine calls need besides the database (`GadgetSocketDeps.kinds`). */
  extras: () => KindsExtras;
  show: (ws: W, s: S, d: GadgetDecision) => void;
  close: (ws: W, s: S, id: string, ok: boolean, text: string) => void;
  /** The old kinds, worded by the socket: a tool's approval, and an agent's or a team's proposal card. */
  approval: (view: ApprovalView) => GadgetDecision;
  card: (
    orgId: string,
    agentId: string,
    messageId: string,
    meta: Record<string, unknown> | null,
  ) => Promise<GadgetDecision | null>;
  /**
   * Whether what an agent asks may go to this Charm (ADR 0295): the person's last word in that conversation came from
   * the Charm, or they asked that agent to call them there. `channelId`: where it was asked, when known; `at`: when it
   * was asked, for what is sent again as the Charm connects (the rule then as it was at that time).
   */
  reaches: (s: S, agentId: string, channelId: string | null, at?: Date) => Promise<boolean>;
}

const CLOSE_GRACE_MS = 400;

/** Events of a person's own channel that can end a decision on the Charm (it is read again, never trusted). */
const ENDS = new Set(["notification.removed", "proposal.decided", "mission.needs_you"]);
const CHANNEL_ENDS = new Set([
  "question.answered",
  "choices.updated",
  "poll.updated",
  "calendar.proposal.updated",
  "action_card.updated",
  "browser.handoff.updated",
  "agent.proposal.updated",
  "team.proposal.updated",
]);

/**
 * How the new kinds reach a Charm that announced `decisions2`: from a message of a conversation it holds, and from
 * what waits on its person in the inbox (`reaches`: only what an agent asks in a conversation held from the Charm, or
 * while the person asked it to call them there, ADR 0295), which is told once as it connects (the last few of the day)
 * and as each one arrives. The same id is never shown twice (`show` keeps what is
 * open and what was seen), so a row of the inbox and the card it is about make one decision.
 */
export function createKindFlows<W, S extends DecisionSession>(deps: KindFlowsDeps<W, S>) {
  const { db, pubsub } = deps;
  /** Inbox row → the decisions it made, to close them when the row goes (done, decided anywhere). */
  const rows = new WeakMap<S, Map<string, string[]>>();

  const ctxOf = (s: S): KindsContext | null =>
    s.gadget && s.decisions2
      ? { db, pubsub, userId: s.gadget.userId, orgId: s.gadget.orgId, extras: deps.extras() }
      : null;

  /**
   * Something decided in the app leaves the Charm, a moment later: when it was this Charm that decided, its own
   * answer ("Respondido") closes the card first, and the app's event that follows would otherwise say nothing.
   */
  const closeLater = (ws: W, s: S, id: string) => {
    const timer = setTimeout(() => deps.close(ws, s, id, true, "Já foi decidido"), CLOSE_GRACE_MS);
    timer.unref?.();
  };

  const open = (s: S) => [...s.decisions.values()].filter((d) => targetOf(d)).length;
  const show = (ws: W, s: S, d: GadgetDecision) => {
    // A few at a time: the screen is small, and the rest are in the app and come when it connects again.
    if (!s.decisions.has(d.id) && open(s) >= MAX_OPEN_KINDS && targetOf(d)) return;
    deps.show(ws, s, d);
  };

  const ownMessage = async (ctx: KindsContext, messageId: string): Promise<GadgetDecision[]> => {
    const [m] = await db
      .select({ authorAgentId: schema.messages.authorAgentId, meta: schema.messages.meta })
      .from(schema.messages)
      .where(and(eq(schema.messages.id, messageId), eq(schema.messages.orgId, ctx.orgId)));
    if (!m?.authorAgentId) return [];
    const old = await deps.card(ctx.orgId, m.authorAgentId, messageId, m.meta);
    return [
      ...(old ? [old] : []),
      ...(await kindsOfMessage(ctx, { id: messageId, authorAgentId: m.authorAgentId, meta: m.meta })),
    ];
  };

  return {
    /** A message of an agent in a conversation the Charm holds: the new kinds it carries. */
    async ofMessage(
      ws: W,
      s: S,
      message: { id: string; authorAgentId: string | null; meta: Record<string, unknown> | null },
      where: string | null = null,
    ) {
      const ctx = ctxOf(s);
      if (!ctx) return;
      for (const d of await kindsOfMessage(ctx, message)) show(ws, s, placed(d, where));
    },

    /** An inbox row of the person that waits on them: told if it is theirs to decide or to be told of. */
    async ofRow(ws: W, s: S, n: Pick<NotificationView, "kind" | "source"> & { id?: string }, at?: Date) {
      const ctx = ctxOf(s);
      if (!ctx) return 0;
      const asked = await kindsOfWaiting(ctx, n, {
        approval: async (id) => {
          const view = await getApproval(db, ctx.userId, ctx.orgId, id).catch(() => null);
          return view?.status === "pending" ? deps.approval(view) : null;
        },
        message: (id) => ownMessage(ctx, id),
      });
      // What waits in the inbox was asked anywhere: only what an agent asks on the Charm's way goes to it.
      const made: GadgetDecision[] = [];
      const where = asked.length > 0 ? await threadWhere(db, ctx.orgId, n.source.threadId) : null;
      for (const d of asked)
        if (d.agentId && (await deps.reaches(s, d.agentId, n.source.channelId ?? null, at)))
          made.push(placed(d, where));
      for (const d of made) show(ws, s, d);
      if (n.id && made.length > 0) {
        const map = rows.get(s) ?? new Map<string, string[]>();
        map.set(
          n.id,
          made.map((d) => d.id),
        );
        rows.set(s, map);
      }
      return made.length;
    },

    /** What the person's channel says: a row that came, a row that went, a mission that needs them. */
    async onUserEvent(ws: W, s: S, event: Record<string, unknown>) {
      const ctx = ctxOf(s);
      if (!ctx) return;
      const type = String(event.type);
      if (type === "notification.upserted") {
        const n = event.notification as NotificationView | undefined;
        // Only what waits on them, not snoozed or done, and that they asked to be told of (`alert`).
        if (!n?.waiting || n.doneAt || n.snoozedUntil || event.alert === false) return;
        await this.ofRow(ws, s, n);
      } else if (type === "mission.needs_you") {
        // A mission is work in the background: it reaches the Charm only while its agent calls the person there.
        for (const d of await kindsOfMissionEvent(ctx, event))
          if (d.agentId && (await deps.reaches(s, d.agentId, null))) show(ws, s, d);
      } else if (type === "notification.removed" && typeof event.id === "string") {
        for (const id of rows.get(s)?.get(event.id) ?? []) closeLater(ws, s, id);
        rows.get(s)?.delete(event.id);
      }
      if (ENDS.has(type)) await this.sweep(ws, s);
    },

    /** A channel event that may have decided something in the app. */
    async onChannelEvent(ws: W, s: S, event: { type?: unknown }) {
      if (typeof event.type === "string" && CHANNEL_ENDS.has(event.type)) await this.sweep(ws, s);
    },

    /** Reads the open decisions again: what was decided in the app, expired or went away leaves the Charm. */
    async sweep(ws: W, s: S) {
      const ctx = ctxOf(s);
      if (!ctx) return;
      for (const d of [...s.decisions.values()]) {
        if (targetOf(d) && !(await stillOpen(ctx, d))) closeLater(ws, s, d.id);
      }
    },

    /**
     * As the Charm connects: what waits on its person, the newest few of the last day, each only if it was asked on
     * the Charm's way when it was asked (`reaches` at its time).
     */
    async resend(ws: W, s: S) {
      const ctx = ctxOf(s);
      if (!ctx) return;
      let told = 0;
      for (const n of await waitingToResend(ctx)) {
        if (told >= WAITING_RESEND.max) break;
        told += await this.ofRow(ws, s, n, new Date(n.since)).catch((e) => {
          deps.log.warn("kind resend", { error: String(e) });
          return 0;
        });
      }
    },
  };
}

/** The handlers of every new kind, one function for all (`GadgetDecisionDeps.handlers`). */
export function kindHandlers(extras: () => KindsExtras & KindsApply): Record<string, DecisionHandler> {
  const handler = createKindHandler(
    (call) => ({
      db: call.db,
      pubsub: call.pubsub,
      userId: call.gadget.userId,
      orgId: call.gadget.orgId,
      extras: extras(),
    }),
    extras,
  );
  return Object.fromEntries([...NEW_KINDS].map((k) => [k, handler]));
}
