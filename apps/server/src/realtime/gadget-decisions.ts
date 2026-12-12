import { commandKind, type PubSub } from "@agenteschat/adapters";
import { approvalAction } from "@agenteschat/client/lib/approval-kind";
import { approvalTitle } from "@agenteschat/client/lib/approval-words";
import { and, asc, type Database, desc, eq, inArray, notInArray, schema } from "@agenteschat/db";
import {
  type AgentAppearance,
  type ApprovalView,
  agentProposalOf,
  createProposedAgent,
  createTeam,
  decideApproval,
  denyAgentProposal,
  denyTeam,
  type GadgetRow,
  highRisk,
  neverInRoutine,
  type ProposedAgentDeps,
  teamProposalOf,
} from "@agenteschat/engine";
import { serverText } from "@agenteschat/i18n";
import { accentSky, isAccentHex } from "@agenteschat/tokens/accent";
import { AGENT_GRADIENTS, gradientOf } from "@agenteschat/ui/agent/engine";
import { domainStatus } from "../http/errors";
import type { KindName } from "./gadget-decision-kinds";

/** The kinds every firmware that shows decisions knows. The ones that came with `decisions2` are `isNewKind`. */
export type GadgetDecisionKind = "approval" | "agent" | "team" | KindName;

/** How the Charm draws a face: an agent's look with its gradient already resolved (the frame `agents` has the same). */
export interface GadgetLook {
  color: string;
  gradient: [string, string];
  eyes: string;
  accessory: string;
}

/**
 * A decision the gadget shows: yes or no on the screen, or the person's own words by voice. The fields after `no` are
 * the contract's `decisions2` ones (docs of the Charm's decisions v2): only a firmware that announced `decisions2`
 * gets them (`frameOf`).
 */
export interface GadgetDecision {
  /** The approval's id, or the card message's id for a proposed agent or team. */
  id: string;
  kind: GadgetDecisionKind;
  agentId: string;
  title: string;
  detail: string;
  yes: string;
  no: string;
  /** "decide" (the default), "refuse_only" (accepting is in the app) or "open_app" (it only says so: "Entendi"). */
  mode?: "decide" | "refuse_only" | "open_app";
  /** Why the app is needed, when `mode` is not "decide". */
  why_app?: string;
  /** "high": the screen says "Risco alto". */
  risk?: "high";
  /** Where it runs or who it goes to. */
  where?: string;
  /** The literal content (a command, an email), up to `MAX_BODY`: the Charm pages it. */
  body?: string;
  /** Up to four short lines of summary. */
  lines?: string[];
  /** The look of the agent proposed, to draw as a thumbnail; `lookFrom`: the one before, for a change. */
  look?: GadgetLook;
  lookFrom?: GadgetLook;
  /** Two to four labels when the answer is a choice (`choice`: the index). */
  options?: string[];
  expiresAt?: string;
  /**
   * Quick replies (contract "Respostas rápidas"): questions answered one after the other, each one of two to four
   * options, sent back together as `choices`. Only a firmware that announced `steps` is shown them (`frameOf`); to
   * the others the decision is what the fields above say (the app's, `open_app`).
   */
  steps?: GadgetStep[];
}

/** One question of a quick reply: its words and its two to four options. */
export interface GadgetStep {
  title: string;
  options: string[];
}

/**
 * What a gadget's person says to a decision: yes or no, one of its `options`, a pick for each of its `steps`
 * (`choices`), or "seen" (`open_app`'s "Entendi").
 */
export type GadgetAnswer = { yes: boolean } | { choice: number } | { choices: number[] } | { seen: true };

/** What the decisions need of a gadget's socket session. */
export interface DecisionSession {
  gadget: GadgetRow | null;
  /** Decisions shown on the gadget, by id: closed there when they are decided anywhere. */
  decisions: Map<string, GadgetDecision>;
  /** The firmware shows decisions (`hello.firmware` 0.14.1 or later: 0.14.0 could not leave that screen). */
  decides: boolean;
  /** The firmware announced `decisions2` in its hello: it takes the contract's new fields and kinds. */
  decisions2: boolean;
  /** The firmware announced `steps`: it answers quick replies of several questions on its own screen. */
  steps: boolean;
}

/** What a kind's handler gets: who decides and the means the app's own routes have. */
export interface DecisionCall {
  db: Database;
  pubsub: PubSub;
  gadget: GadgetRow;
  memory?: Parameters<typeof decideApproval>[0]["memory"];
  gateway?: ProposedAgentDeps["gateway"];
  decideApproval: typeof decideApproval;
}

/**
 * What a yes, no or choice does for one kind of decision, as the app's buttons do it. It returns the words the
 * Charm shows ("Aprovado"); an error carries the HTTP `status` the routes give (403, 404, 409).
 */
export type DecisionHandler = (call: DecisionCall, d: GadgetDecision, answer: GadgetAnswer) => Promise<string>;

export interface GadgetDecisionDeps<W> {
  db: Database;
  pubsub: PubSub;
  log: { info(msg: string, data?: object): void; warn(msg: string, data?: object): void };
  /** Writes a frame to the gadget's socket. */
  send: (ws: W, frame: Record<string, unknown>) => void;
  /** What deciding from the gadget needs, as the app's routes have it (`GadgetSocketDeps.decisions`). */
  decisions?: () => {
    memory?: Parameters<typeof decideApproval>[0]["memory"];
    gateway?: ProposedAgentDeps["gateway"];
    wake?: () => void;
  };
  /** Handlers of the kinds added after the three below (`gadget-decision-kinds.ts`), by kind. */
  handlers?: Partial<Record<string, DecisionHandler>>;
  /** Kinds only a `decisions2` firmware knows, added along with their handlers. */
  newKinds?: ReadonlySet<string>;
  /** For tests: the engine's own `decideApproval` unless given. */
  decideApproval?: typeof decideApproval;
  /** For tests: the clock. */
  now?: () => Date;
}

/** What a speaker can say: no markdown marks, links as their words, code left out. */
export function speakable(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/[*_~>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function cut(text: string, max: number) {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const end = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  return `${end > max / 2 ? head.slice(0, end + 1) : head}`;
}

/** The body's top and bottom colors as the apps draw them, with the workspace's accent for `sky` (ADR 0193). */
export function gradient(color: string | undefined, accent: string | null): [string, string] {
  if (!color || color === "sky") return accent ? accentSky(accent) : (AGENT_GRADIENTS.sky as [string, string]);
  return gradientOf(color) as [string, string];
}

/**
 * Where a person's message sent from a Charm came from (`meta.via`): the apps show it as "via Charm" with the tag of a
 * message sent through a connected AI app (ADR 0119), and the server reads it to tell the Charm's way (ADR 0295).
 */
export const gadgetVia = (gadgetId: string) => ({ kind: "app", name: "Charm", brand: null, gadgetId });

/** The look an agent has when it picked none (the apps' default; engine `gadgets.ts` has the same). */
const DEFAULT_LOOK: AgentAppearance = { color: "sky", eyes: "round", accessory: "none" };

/** A proposed look (null: the default) as the Charm draws it, its gradient resolved as `agentFrame` does. */
export const lookOf = (appearance: AgentAppearance | null | undefined, accent: string | null): GadgetLook => {
  const a = appearance ?? DEFAULT_LOOK;
  return { color: a.color, gradient: gradient(a.color, accent), eyes: a.eyes, accessory: a.accessory };
};

/** The screen's limits (the contract): what is longer is cut, or sent to the app. */
const MAX_TITLE = 140;
const MAX_DETAIL = 400;
const MAX_WHERE = 80;
const _MAX_WHY_APP = 120;
const MAX_LINE = 60;
const MAX_LINES = 4;
/** The longest `body` the Charm pages through: a command or an email longer than this is the app's to read. */
export const MAX_BODY = 1200;

/** How many decisions seen ("Entendi") are kept for a gadget: the oldest are forgotten first. */
const SEEN_MAX = 200;

/** The buttons of a quick reply's last screen, where the picks are reviewed and sent. */
const STEPS_SEND = "Enviar";
const STEPS_LATER = "Agora não";

/**
 * The frame a firmware is sent, by what it announced: a quick reply's own frame to one that knows `steps` (the
 * questions and their options, nothing of the app's fallback); all of the decision but `steps` to one that knows
 * `decisions2`; and to the firmwares before it, the frame they always had.
 */
export const frameOf = (d: GadgetDecision, firmware: { decisions2: boolean; steps: boolean }) => {
  const { steps, ...rest } = d;
  if (steps && firmware.steps) {
    const { id, kind, agentId, title, detail, where, expiresAt } = d;
    return {
      type: "decision",
      id,
      kind,
      agentId,
      title,
      detail,
      yes: STEPS_SEND,
      no: STEPS_LATER,
      ...(where ? { where } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      steps,
    };
  }
  if (firmware.decisions2) return { type: "decision", ...rest };
  const { id, kind, agentId, title, detail, yes, no } = d;
  return { type: "decision", id, kind, agentId, title, detail, yes, no };
};

/** Whether `choices` is one pick for each step, each one of that step's options. */
const fitsSteps = (steps: GadgetStep[] | undefined, choices: number[]) =>
  !!steps &&
  choices.length === steps.length &&
  choices.every((c, i) => Number.isInteger(c) && c >= 0 && c < (steps[i]?.options.length ?? 0));

/** The words a request that the person can't see whole or decide here says, in the Charm's `why_app`. */
const TOO_LONG = "Longo demais para a tela. Abra o app para ver tudo e decidir.";

/** Actions whose approval risks production, a loss, a payment or something leaving the company. */
const RISKY_ACTIONS = new Set(["merge", "deploy", "rollback", "delete", "send"]);

/** The tools that run what their input says on the agent's computer, and the input that is what runs. */
const COMMAND_TOOLS = new Set(["run_code", "start_task"]);

const str = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * What a command tool's call will run, literally, and whether the server can name its kind: `commandKind` null (a
 * pipe, a redirect, `sudo`, `rm -rf`, a script, any code but bash, a task for an AI) is what the gateway keeps no rule
 * for, and the Charm marks as high risk. Null: the call is not a command.
 */
function commandOf(tool: string, params: Record<string, unknown>): { text: string; known: boolean } | null {
  if (!COMMAND_TOOLS.has(tool) && typeof params.command !== "string") return null;
  const shell =
    tool === "run_code"
      ? str(params.language) === "bash"
        ? str(params.code)
        : null
      : tool === "start_task"
        ? str(params.prompt) || (str(params.executor) && str(params.executor) !== "shell")
          ? null
          : str(params.command)
        : str(params.command);
  const text = shell ?? (str(params.code) || str(params.prompt) || str(params.command));
  if (!text.trim()) return null;
  // The same kind the Tool Gateway keeps a rule by (`rememberKinds`): one that has none is not a plain command.
  const known = shell !== null && (commandKind(shell.trim()) ?? commandKind(shell.trim(), true)) !== null;
  return { text, known };
}

/** Where a command runs: its computer by name when the call names one, else the agent's own; its branch. */
function whereCommand(params: Record<string, unknown>): string {
  const computer = str(params.computer).trim();
  const own = computer && computer !== "auto" ? `no computador ${computer}` : "no computador do agente";
  const branch = str(params.branch).trim();
  return cut(branch ? `${own} · ramo ${branch}` : own, MAX_WHERE);
}

/** How the gadget's decisions are made: what to show for each request and what a yes or no from it does. */
export function createGadgetDecisions<W, S extends DecisionSession>(deps: GadgetDecisionDeps<W>) {
  const { db, pubsub, log, send } = deps;
  const approve = deps.decideApproval ?? decideApproval;

  /**
   * The decisions a gadget's person said "Entendi" to, by gadget: a Charm that reconnects (it sleeps, the network
   * drops, the server restarts) is sent what is still waiting again, and what was seen must not come back. Kept in
   * `gadget_seen` (ADR 0295), read once per gadget as it connects; this is that table's copy, for `showDecision`.
   */
  const seen = new Map<string, Set<string>>();
  const loadSeen = async (gadgetId: string) => {
    if (seen.has(gadgetId)) return;
    const rows = await db
      .select({ id: schema.gadgetSeen.decisionId })
      .from(schema.gadgetSeen)
      .where(eq(schema.gadgetSeen.gadgetId, gadgetId))
      .orderBy(asc(schema.gadgetSeen.seenAt))
      .limit(SEEN_MAX);
    if (!seen.has(gadgetId)) seen.set(gadgetId, new Set(rows.map((r) => r.id)));
  };
  const markSeen = async (gadget: Pick<GadgetRow, "id" | "orgId">, id: string) => {
    const gadgetId = gadget.id;
    const ids = seen.get(gadgetId) ?? new Set<string>();
    ids.delete(id);
    ids.add(id);
    for (const old of ids) {
      if (ids.size <= SEEN_MAX) break;
      ids.delete(old);
    }
    seen.set(gadgetId, ids);
    await db
      .insert(schema.gadgetSeen)
      .values({ orgId: gadget.orgId, gadgetId, decisionId: id })
      .onConflictDoUpdate({
        target: [schema.gadgetSeen.gadgetId, schema.gadgetSeen.decisionId],
        set: { seenAt: new Date() },
      });
    // The newest few hundred stay: older ones are long decided or expired in the app.
    const mine = eq(schema.gadgetSeen.gadgetId, gadgetId);
    const newest = db
      .select({ id: schema.gadgetSeen.decisionId })
      .from(schema.gadgetSeen)
      .where(mine)
      .orderBy(desc(schema.gadgetSeen.seenAt))
      .limit(SEEN_MAX);
    await db.delete(schema.gadgetSeen).where(and(mine, notInArray(schema.gadgetSeen.decisionId, newest)));
  };

  /** A tool's approval in the words the app shows it, with why the agent asked, and its target in sight. */
  const decisionOfApproval = (view: ApprovalView): GadgetDecision => {
    const t = ((key: string, options?: Record<string, unknown>) => {
      const vars = Object.fromEntries(
        Object.entries(options ?? {}).flatMap(([k, v]) =>
          typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? [[k, String(v)]] : [],
        ),
      );
      const text = serverText("pt-BR", key, vars);
      return text === key && typeof options?.defaultValue === "string" ? options.defaultValue : text;
    }) as unknown as Parameters<typeof approvalTitle>[0];
    let title = view.title;
    try {
      title = approvalTitle(t, view as unknown as Parameters<typeof approvalTitle>[1]);
    } catch {
      // the server's own title
    }
    const params = view.params ?? {};
    const why = (params.why as string | undefined) ?? "";
    const decision: GadgetDecision = {
      id: view.id,
      kind: "approval",
      agentId: view.agentId,
      title: cut(title, MAX_TITLE),
      detail: cut(speakable(why || view.detail || ""), MAX_DETAIL),
      yes: "Aprovar",
      no: "Recusar",
      expiresAt: view.expiresAt,
    };

    const command = commandOf(view.tool, params);
    const email = view.email;
    let body = "";
    if (command) {
      body = command.text;
      decision.where = whereCommand(params);
    } else if (email) {
      body = [email.subject, email.body].filter(Boolean).join("\n\n");
      decision.where = cut(`e-mail para ${email.to.join(", ")}`, MAX_WHERE);
    }

    const action = approvalAction(view);
    if (
      highRisk(view.tool, view.scope) ||
      RISKY_ACTIONS.has(action) ||
      neverInRoutine(view.tool) ||
      (command && !command.known)
    )
      decision.risk = "high";

    // What the person can't read whole is not theirs to approve here: the Charm says to open the app.
    if (body.length > MAX_BODY) {
      decision.mode = "open_app";
      decision.why_app = TOO_LONG;
      decision.yes = "Entendi";
    } else if (body) decision.body = body;
    return decision;
  };

  /** The names of channels, in the order of the ids given. */
  const channelNames = async (ids: string[]): Promise<string[]> => {
    if (ids.length === 0) return [];
    const rows = await db
      .select({ id: schema.channels.id, name: schema.channels.name })
      .from(schema.channels)
      .where(inArray(schema.channels.id, ids));
    const byId = new Map(rows.map((r) => [r.id, r.name]));
    return ids.flatMap((id) => (byId.has(id) ? [`#${byId.get(id)}`] : []));
  };

  /** The workspace's accent, which the `sky` gradient takes (ADR 0193). */
  const accentOf = async (orgId: string): Promise<string | null> => {
    const [org] = await db
      .select({ accent: schema.organizations.accent })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, orgId));
    return isAccentHex(org?.accent) ? org.accent : null;
  };

  /** An agent's or a team's proposal waiting on the person, as a decision; null for any other message. */
  const decisionOfCard = async (
    orgId: string,
    agentId: string,
    messageId: string,
    meta: Record<string, unknown> | null | undefined,
  ): Promise<GadgetDecision | null> => {
    const agent = agentProposalOf(meta);
    if (agent?.state === "pending") {
      const { draft, why } = agent.params;
      const channels = await channelNames(draft.channelIds ?? []);
      const ai = draft.ai;
      const thinks = ai?.kind === "account" ? ai.label : ai?.kind === "model" ? (ai.key ?? "") : "";
      const grants = [
        draft.access?.length ? `+${draft.access.length} ${draft.access.length === 1 ? "app" : "apps"}` : "",
        draft.mail?.length ? "e-mail" : "",
        draft.routine ? "rotina" : "",
      ].filter(Boolean);
      const lines = [
        `@${draft.handle} · ${draft.role}`,
        thinks ? `Pensa com ${thinks}` : "",
        channels.length ? `No canal ${channels.join(", ")}` : "",
        grants.join(" · "),
      ]
        .filter(Boolean)
        .map((l) => cut(l, MAX_LINE))
        .slice(0, MAX_LINES);
      return {
        id: messageId,
        kind: "agent",
        agentId,
        title: `Criar o agente ${draft.name}?`,
        detail: cut([draft.role, why].filter(Boolean).join(". "), MAX_DETAIL),
        yes: "Criar",
        no: "Recusar",
        lines,
        look: lookOf(draft.appearance, await accentOf(orgId)),
        expiresAt: agent.expiresAt,
      };
    }
    const team = teamProposalOf(meta);
    if (team && (team as { state?: string }).state === "pending") {
      const members = team.params.agents;
      const names = members.map((a) => (a as { name?: string }).name).filter(Boolean);
      const person = (a: (typeof members)[number]) => cut([a.name, a.role].filter(Boolean).join(" · "), MAX_LINE);
      // The count first, then who and what each does; when they don't all fit, the rest is counted.
      const shown = members.length > MAX_LINES - 1 ? MAX_LINES - 2 : members.length;
      const lines = [
        `${members.length} ${members.length === 1 ? "agente" : "agentes"}`,
        ...members.slice(0, shown).map(person),
        ...(shown < members.length
          ? [`+${members.length - shown} ${members.length - shown === 1 ? "outro" : "outros"}`]
          : []),
      ];
      return {
        id: messageId,
        kind: "team",
        agentId,
        title: cut(`Criar a equipe: ${names.join(", ")}?`, MAX_TITLE),
        detail: "",
        yes: "Criar",
        no: "Recusar",
        lines,
        ...(members[0] ? { look: lookOf(members[0].appearance, await accentOf(orgId)) } : {}),
        expiresAt: team.expiresAt,
      };
    }
    return null;
  };

  /** Whether this firmware can be shown the decision at all: a kind that came later needs `decisions2`. */
  const knows = (s: S, d: GadgetDecision) => s.decisions2 || !deps.newKinds?.has(d.kind);

  const showDecision = (ws: W, s: S, d: GadgetDecision) => {
    if (!s.decides || s.decisions.has(d.id) || !knows(s, d)) return;
    if (s.gadget && seen.get(s.gadget.id)?.has(d.id)) return;
    if (d.expiresAt && Date.parse(d.expiresAt) <= (deps.now?.() ?? new Date()).getTime()) return;
    s.decisions.set(d.id, d);
    send(ws, frameOf(d, s));
  };

  /** Closes a decision on the gadget: `ok` false keeps it open there with `text` saying why. */
  const closeDecision = (ws: W, s: S, id: string, ok: boolean, text: string) => {
    if (!s.decisions.has(id)) return;
    if (ok) s.decisions.delete(id);
    send(ws, { type: "decided", id, ok, text });
  };

  /** What each kind does with an answer, as the app's own buttons do (never "Aprovar sempre"). */
  const handlers: Record<string, DecisionHandler> = {
    async approval(call, d, answer) {
      const yes = "yes" in answer && answer.yes;
      await call.decideApproval({ db, pubsub, memory: call.memory }, call.gadget.userId, call.gadget.orgId, d.id, {
        decision: yes ? "approve" : "refuse",
        ...(yes ? {} : { reason: "Recusado pelo Charm" }),
      });
      return yes ? "Aprovado" : "Recusado";
    },
    async agent(call, d, answer) {
      const { gadget } = call;
      if ("yes" in answer && answer.yes) {
        await createProposedAgent({ db, pubsub, gateway: call.gateway }, gadget.userId, gadget.orgId, d.id);
        return "Criado";
      }
      await denyAgentProposal({ db, pubsub }, gadget.userId, gadget.orgId, d.id);
      return "Recusado";
    },
    async team(call, d, answer) {
      const { gadget } = call;
      if ("yes" in answer && answer.yes) {
        await createTeam({ db, pubsub, gateway: call.gateway }, gadget.userId, gadget.orgId, d.id);
        return "Criado";
      }
      await denyTeam({ db, pubsub, gateway: call.gateway }, gadget.userId, gadget.orgId, d.id);
      return "Recusado";
    },
    ...deps.handlers,
  };

  /**
   * The person's answer from the gadget, as the app's buttons do it, under their own permissions. "seen" decides
   * nothing: the server stops sending that decision to this gadget, and it stays open in the app.
   */
  const decide = async (ws: W, s: S, id: string, answer: GadgetAnswer) => {
    const gadget = s.gadget;
    const d = s.decisions.get(id);
    if (!gadget || !d) return send(ws, { type: "decided", id, ok: true, text: "Já foi decidido" });
    if ("seen" in answer) {
      await markSeen(gadget, id).catch((error) => log.warn("gadget seen not kept", { error: String(error) }));
      return closeDecision(ws, s, id, true, "");
    }
    // What the screen didn't offer is not accepted: a decision that only says "open the app" can't be decided here,
    // one that only refuses can't be accepted, a choice is one of the options shown, and a quick reply's picks are
    // one for each of its steps, from a firmware that was shown them.
    const accepting = "yes" in answer ? answer.yes : true;
    const quick = "choices" in answer;
    const offered = quick
      ? s.steps && fitsSteps(d.steps, answer.choices)
      : "choice" in answer
        ? Number.isInteger(answer.choice) && answer.choice >= 0 && answer.choice < (d.options?.length ?? 0)
        : !d.options?.length;
    if (!offered || (!quick && (d.mode === "open_app" || (d.mode === "refuse_only" && accepting))))
      return closeDecision(ws, s, id, false, "Abra o app para decidir.");
    const extra = deps.decisions?.() ?? {};
    const handler = handlers[d.kind];
    try {
      if (!handler) throw new Error(`no handler for ${d.kind}`);
      const text = await handler(
        { db, pubsub, gadget, memory: extra.memory, gateway: extra.gateway, decideApproval: approve },
        d,
        answer,
      );
      extra.wake?.();
      log.info("gadget decided", {
        gadgetId: gadget.id,
        kind: d.kind,
        answer: "yes" in answer ? answer.yes : quick ? "choices" : "choice",
      });
      closeDecision(ws, s, id, true, text);
    } catch (error) {
      const status = domainStatus(error);
      log.warn("gadget decision failed", { kind: d.kind, status, error: String(error) });
      const why =
        status === 403
          ? "Você não pode decidir isto. Abra o app."
          : status === 409 || status === 404
            ? "Já foi decidido"
            : "Não deu certo. Abra o app.";
      closeDecision(ws, s, id, status === 409 || status === 404, why);
    }
  };

  return { decisionOfApproval, decisionOfCard, showDecision, closeDecision, decide, loadSeen };
}
