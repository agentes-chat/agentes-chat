import { join } from "node:path";
import {
  channelTopic,
  loadOpus,
  OPUS_FRAME_MS,
  type Opus,
  type OpusDecoder,
  orgTopic,
  type PubSub,
  type RealtimeEvent,
  type Unsubscribe,
  userTopic,
  type VoiceOut,
  wavOfPcm16,
} from "@agenteschat/adapters";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { and, asc, type Database, desc, eq, gte, isNull, lte, schema, sql } from "@agenteschat/db";
import {
  type AgentAi,
  type AgentStatusLine,
  type AiStatusDeps,
  type ApprovalView,
  acceptVoiceClip,
  agentAiState,
  agentStatuses,
  answerCharmReminder,
  authenticateGadget,
  BRAIN_NAMES,
  type CallEnder,
  CHARM_NOTE_MAX,
  CHARM_REC_DONE_EVENT,
  CHARM_REMINDER_EVENT,
  CHARM_VIEWS_APP,
  charmAppOf,
  charmReachSince,
  type decideApproval,
  endsCallOf,
  GADGET_CONTROL_TOPIC,
  GADGET_FEATURE_REMINDER,
  GADGET_FEATURE_VIEWS,
  GADGET_REACH_EVENT,
  type GadgetPeer,
  type GadgetRow,
  gadgetBoard,
  gadgetChannel,
  gadgetMessageKind,
  gadgetPeers,
  getApproval,
  hasQuestionMark,
  listDms,
  mediaOf,
  noteGadgetFeatures,
  noteGadgetFind,
  noteGadgetScreen,
  noteGadgetUpdate,
  openCharmReminders,
  type ProposedAgentDeps,
  personTimezone,
  posixTz,
  postCharmNote,
  type ReactionCount,
  reminderFrame,
  replyAllowsSql,
  rgb565ToPng,
  settleGadgetUpdate,
  touchGadget,
  type VoiceDeps,
} from "@agenteschat/engine";
import { serverText } from "@agenteschat/i18n";
import { isAccentHex } from "@agenteschat/tokens/accent";
import { type FirmwareSource, isNewerFirmware as isNewer } from "../gadget-firmware";
import { domainStatus } from "../http/errors";
import type { Logger } from "../logger";
import { AVISOS_FEATURES, createGadgetAvisos } from "./gadget-avisos";
import { GadgetCall, heardKind } from "./gadget-call";
import {
  type CaptureFlags,
  type CaptureTalk,
  captureFeatures,
  captureFlagsOf,
  captureReady,
  captureTalkOf,
  createRecorder,
  keptRefusal,
  shortcutTarget,
} from "./gadget-capture";
import {
  createKindFlows,
  type KindsApply,
  type KindsExtras,
  kindHandlers,
  MAX_STEPS,
  NEW_KINDS,
  placed,
  threadWhere,
} from "./gadget-decision-kinds";
import {
  createGadgetDecisions,
  cut,
  type GadgetAnswer,
  type GadgetDecision,
  gadgetVia,
  gradient,
  speakable,
} from "./gadget-decisions";
import { createGadgetViews } from "./gadget-views";

/**
 * `GET /api/gadgets/connect`: a voice gadget's WebSocket. No cookie and no Origin (it is not a browser); the first
 * frame (`hello`) carries its token (`agg_…`). The gadget picks one of its person's agents and talks to it directly, in
 * the person's DM with that agent: its recording goes in as a voice message (ADR 0100, the server's own speech
 * engine turns it into text), and that agent's replies come back as text and, when the server has a voice
 * (`TTS_URL`), as speech. The socket follows every one of the person's DMs with the gadget's agents, so a reply from
 * an agent the person moved away from still reaches the gadget, named by its `agentId`: the gadget shows it on a
 * screen of its own, never on another agent's face. The shape follows the Hermes Gadget protocol's turns (MIT, a
 * hardware reference): a live working phrase, progress lines and the final reply.
 *
 * Gadget → server (text frames, JSON):
 *   `{type:"hello", token, firmware, features:["find"]}` · `{type:"select", agentId}` · `{type:"talk.begin"}` (the
 *   button went down: the agent starts getting ready while the person speaks; optional, an older Charm sends only
 *   `talk.start`) · `{type:"talk.start"}` then binary frames of
 *   16-bit mono PCM at 16 kHz, or with `format:"opus"` (when `ready` says `listen:["opus"]`) one Opus packet per
 *   binary frame, decoded here (a tenth of the bytes on the way up) · `{type:"talk.end"}` or `{type:"talk.cancel"}` · `{type:"ping"}` ·
 *   `{type:"find.status", state:"ringing"|"stopped", by}` (the sound of "Find device" began or ended; `by` is
 *   `touch`, `button`, `timeout` or `app`) · `talk.start` may name the Charm app it was said in (`app:"calorias"`),
 *   which the agent reads beside the words · `{type:"note", agentId, app, text}` (one of its apps writes in the DM, as
 *   the person: `sent` when posted, `error` with the reason when not) · `{type:"decide", id, choices:[n,…]}` (a quick
 *   reply's picks, one per step, from a firmware that announced `steps`) ·
 *   `{type:"reminder.answer", id, answer:"ok"|"snooze"|"missed", at?, why?}` (what the person did with a reminder on
 *   the Charm, or that it did not ring there: `why` is `off`, `late` or `unanswered`; from a firmware that announced
 *   `reminder`)
 * Server → gadget (every agent's frame names its `agentId`):
 *   `{type:"ready", person, org, agents, features, tz}` (`features`: what this server takes beyond the basics, `note` and
 *   `reminder`; `tz`: `{zone, posix}`, the person's time zone here, else the workspace's, as an IANA name and the POSIX
 *   rule the Charm's clock takes) · `{type:"agents", agents}` (an agent's name or look changed) ·
 *   `{type:"selected", agentId}` · `{type:"sent", agentId}` · `{type:"heard", agentId, text}` (what the person said;
 *   empty: nothing made out) · `{type:"agent", agentId, state:"thinking"|"typing"|"idle"}` ·
 *   `{type:"status", agentId, text}` (its working line, "" clears it) · `{type:"work", agentId, title, live, next}`
 *   (long work in the background, ADR 0121; `next` the next update's ISO time) ·
 *   `{type:"reply", agentId, kind:"reply"|"progress"|"ask", text, audio:bytes, rate}` then binary PCM frames ·
 *   `{type:"reply.end", agentId}` · `{type:"error", code, message}` · `{type:"pong"}` ·
 *   `{type:"find", who, seconds}` (sound until found: `who` is the first name of who asks, `seconds` the limit) ·
 *   `{type:"find.stop"}` ·
 *   `{type:"reminder", op:"set", id, at, text, agentId, agentName, missed?}` · `{type:"reminder", op:"cancel", id}` ·
 *   `{type:"reminder", op:"sync", ids}` (to a firmware that announced `reminder`: the reminders it keeps, the nearest
 *   first, ADR 0295; `sync` after connecting and after each change lists the ones open, and the Charm drops the rest)
 *   `progress` is a line said before slow work (`say_now`, ADR 0207), shown as the working line and not spoken;
 *   `ask` is a card that waits on the person (their approval, their hands on the agent's computer).
 * What a Charm captures (its shortcuts, speech it kept while offline: ADR 0320) has its frames in `gadget-capture.ts`.
 */

export const GADGET_CONNECT_PATH = "/api/gadgets/connect";
const RATE = 16_000;
/** A minute of speech at most, like a long voice note. */
const MAX_TALK_BYTES = RATE * 2 * 60;
const MIN_TALK_BYTES = RATE * 2 * 0.3;
const AUDIO_FRAME = 4096;
/** Replies longer than this are spoken up to here: the rest stays in the app. */
const MAX_SPOKEN = 1200;
/** Under an agent's face while the person asked it to call them on the Charm (ADR 0295). */
const CALLS_HERE_LINE = "Te chamo pelo Charm";

/** The feature of a firmware that shows the decisions of the contract's version 2 (`hello.features`). */
const GADGET_FEATURE_DECISIONS2 = "decisions2";
/** The feature of a firmware that answers quick replies, questions one after the other (`hello.features`). */
const GADGET_FEATURE_STEPS = "steps";
/** The title of a note the server didn't post, on the agent's screen (`failed`). */
const NOTE_FAILED = "Não anotei";
/** The title when what the person did on a screen did not reach its agent (`failed`). */
const VIEW_NOTE_FAILED = "Não avisei o agente";
/**
 * What this server takes beyond the basics, said in `ready.features`: the apps' notes, reminders, screens, and the
 * notices, focus and places of ADR 0322.
 */
const SERVER_FEATURES = ["note", GADGET_FEATURE_REMINDER, GADGET_FEATURE_VIEWS, ...AVISOS_FEATURES];

/**
 * What a `decide` frame says: yes or no, the index of an option, a pick for each step of a quick reply, or that the
 * person saw it ("Entendi").
 */
export function answerOf(frame: Record<string, unknown>): GadgetAnswer | null {
  if (frame.answer === "seen") return { seen: true };
  if (Array.isArray(frame.choices)) {
    const picks = frame.choices;
    if (picks.length === 0 || picks.length > MAX_STEPS || !picks.every((n) => Number.isInteger(n))) return null;
    return { choices: picks as number[] };
  }
  if (typeof frame.choice === "number" && Number.isInteger(frame.choice)) return { choice: frame.choice };
  if (frame.answer === "yes" || frame.answer === "no") return { yes: frame.answer === "yes" };
  return null;
}

/** How often the firmware repository is read for a new release (it is cached as long in `gadget-firmware.ts`). */
const FIRMWARE_WATCH_MS = 10 * 60_000;

/** Whether a firmware version (`0.14.1`) is at least `min`. */
function firmwareAtLeast(version: string, min: [number, number, number]): boolean {
  const parts = version.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const a = parts[i] ?? 0;
    const b = min[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

/** Speech's PCM in one piece, from the binary frames it came in. */
function joinedPcm(parts: readonly Uint8Array[], bytes: number): Uint8Array {
  const pcm = new Uint8Array(bytes);
  let at = 0;
  for (const p of parts) {
    pcm.set(p, at);
    at += p.byteLength;
  }
  return pcm;
}

/** The warm-up a Charm asked for (`talk.begin`) already covers a `talk.start` this soon after: warmed once a turn. */
const WARM_ONCE_MS = 15_000;

/** A turn older than this is not the reply's: the agent spoke on its own, long after (`GadgetSession.turn`). */
const TURN_MAX_MS = 5 * 60_000;

/** When each step of what the person last said happened (`performance.now()`): the `gadget turn` log reads them. */
interface GadgetTurn {
  endAt: number;
  acceptedAt?: number;
  heardAt?: number;
  thinkAt?: number;
}

/**
 * The steps of one turn in ms since the person let go of the button, for the log line that says where the wait
 * went. A step that never happened (no thinking line, no voice) is left out.
 */
export function turnTimings(turn: GadgetTurn, textAt: number, voice?: { firstAt?: number; endAt: number }) {
  const since = (at: number | undefined) => (at === undefined ? undefined : Math.max(0, Math.round(at - turn.endAt)));
  const steps = {
    acceptedMs: since(turn.acceptedAt),
    heardMs: since(turn.heardAt),
    thinkMs: since(turn.thinkAt),
    textMs: since(textAt),
    firstAudioMs: since(voice?.firstAt),
    endMs: since(voice?.endAt ?? textAt),
  };
  return Object.fromEntries(Object.entries(steps).filter(([, ms]) => ms !== undefined));
}

export interface GadgetSocketData {
  kind: "gadget";
  session: GadgetSession | null;
}

interface GadgetSession {
  calls: boolean;
  inputOpus?: Opus | null;
  call?: GadgetCall;
  dialing?: string;
  gadget: GadgetRow | null;
  agentId: string | null;
  channelId: string | null;
  talk: Uint8Array[] | null;
  talkBytes: number;
  /** The speech arrives as Opus packets (`talk.start` with `format:"opus"`): each is decoded as it comes. */
  talkDecoder: OpusDecoder | null;
  /** Bytes of speech that came over the network (less than `talkBytes` when it came as Opus). */
  talkWire: number;
  subs: Unsubscribe[];
  /** Each DM the socket follows, by channel: the agent it is with and its subscription. */
  channels: Map<string, { agentId: string; unsub: Unsubscribe }>;
  /** Agents of the gadget's list (ids), for the workspace's broadcasts. */
  peers: Set<string>;
  /** Each agent's last working line sent, not to send it twice. */
  lines: Map<string, string>;
  /** Replies are spoken in order, one after the other. */
  speaking: Promise<void>;
  /** The gadget's own switch: false shows replies as text only (no voice made, less battery and cost). */
  speak: boolean;
  /** The firmware plays speech as it arrives (`hello.stream`): the reply's text goes first, its voice in pieces. */
  stream: boolean;
  /** The firmware decodes Opus (`hello.formats`): speech goes as one 40 ms packet per frame, a tenth of PCM. */
  opus: boolean;
  /**
   * Whether each agent's conversation is held from this gadget now (the person's last word there came from it).
   * Only those reach the gadget: what the person does in the app stays in the app, and the gadget sleeps through it.
   */
  held: Map<string, boolean>;
  /** Agents the gadget was told are working, so it is always told when they stop. */
  busy: Set<string>;
  /** Decisions shown on the gadget, by id: closed there when they are decided anywhere. */
  decisions: Map<string, GadgetDecision>;
  /** The firmware shows decisions (`hello.firmware` 0.14.1 or later: 0.14.0 could not leave that screen). */
  decides: boolean;
  /** The firmware announced `decisions2` (`hello.features`): it takes the new fields and kinds of a decision. */
  decisions2: boolean;
  /** The firmware announced `steps` (`hello.features`): it answers quick replies of several questions on its screen. */
  steps: boolean;
  /** The firmware announced `reminder` (`hello.features`): it keeps and rings the person's Charm reminders. */
  reminders: boolean;
  /** The firmware announced `views` (`hello.features`): it shows and keeps the agents' screens (ADR 0321). */
  views: boolean;
  /** The Charm app the speech being recorded was said in (`talk.start`'s `app`), or null. */
  talkApp: string | null;
  /** What the firmware and this server take of the Charm's capture (ADR 0320: shortcuts, the queue, the recorder). */
  capture: CaptureFlags;
  /** The speech being recorded was kept offline, or is a recording's segment (`talk.start`, ADR 0320), or null. */
  talkCapture: CaptureTalk | null;
  /** Reactions of the agent already shown, by message and reaction: someone else reacting doesn't show them again. */
  reacted: Set<string>;
  /** When the agent was last warmed for this gadget's person (`GadgetSocketDeps.warm`), performance.now(). */
  warmedAt: number;
  /** The turn in progress, from the button's release to the reply, until its reply is spoken (`turnTimings`). */
  turn: GadgetTurn | null;
  /** A picture of the screen arriving (`screen`, then its bytes): the binary frames are its until it is whole. */
  shot: { w: number; h: number; bytes: number; asleep: boolean; parts: Uint8Array[]; got: number } | null;
}

export interface GadgetSocketDeps {
  db: Database;
  pubsub: PubSub;
  voice: () => VoiceDeps | undefined;
  /** Who speaks replies now (the owner's choice in Settings, else the environment's); null: replies are text only. */
  voiceOut: () => VoiceOut | null;
  /** The voices of the provider in use, to tell an agent's own voice it still has from one left by another. */
  agentVoices?: () => Promise<{ voices: { id: string }[] } | null>;
  log: Logger;
  /**
   * The person is about to be heard here, in this DM: what will answer gets ready (the agent's CLI, a speech server
   * that loads its model on demand), as the apps do while someone types or records. Never awaited, its failure is
   * nobody's. Absent: nothing is warmed.
   */
  warm?: (where: { orgId: string; channelId: string; userId: string }) => Promise<void>;
  /**
   * Wakes the job workers, as the app's voice route does after it accepts a recording: the clip's transcription starts
   * at once instead of at the outbox's next tick (up to a second later, half of one on average). Absent: the tick.
   */
  wakeWorkers?: () => void;
  /** Where each picture of a gadget's screen is also saved as `<gadgetId>.png` (`GADGET_SCREEN_DIR`), or nowhere. */
  screenDir?: string;
  /**
   * What deciding from the gadget needs, as the app's routes have it: how a refusal's lesson is judged, the gateway
   * that suggests a proposed agent's AI, and waking the workers so an approved run goes on at once.
   */
  decisions?: () => {
    memory?: Parameters<typeof decideApproval>[0]["memory"];
    gateway?: ProposedAgentDeps["gateway"];
    wake?: () => void;
  };
  /**
   * What the new kinds of decision (`gadget-decision-kinds.ts`) apply their answers with, as the app's routes build
   * them: the missions' deps, the drive, the public address, how a deleted agent's work stops. Absent: they still
   * answer what needs the database alone.
   */
  kinds?: () => KindsExtras & KindsApply;
  /**
   * What the apps ask to tell whether an agent can think now (`agentAiState`): the gadget says it before the person
   * talks, and says why when a run fails, in the app's own words. Absent: neither is said.
   */
  aiStatus?: () => AiStatusDeps;
  /**
   * Where firmware comes from (ADR 0294): each Charm is told on connecting when a newer one is on offer for its board,
   * and the ones connected are told as soon as a new release comes out. Absent: nothing is said.
   */
  firmware?: FirmwareSource;
  /** Tells a Charm's person in the app of the new version (the `gadget_update` notification). */
  notifyFirmware?: (version: string) => Promise<void>;
}

type GadgetSocket = Bun.ServerWebSocket<GadgetSocketData>;

const send = (ws: GadgetSocket, frame: Record<string, unknown>) => {
  if (ws.readyState === 1) ws.send(JSON.stringify(frame));
};

const agentFrame = (p: GadgetPeer, accent: string | null, noAi: string) => ({
  id: p.agentId,
  name: p.name,
  color: p.appearance.color,
  gradient: gradient(p.appearance.color, accent),
  eyes: p.appearance.eyes,
  accessory: p.appearance.accessory,
  rightHand: p.rightHand,
  ...(noAi ? { noAi } : {}),
});

/** The short line under an agent that can't think now, by cause: what the person does next fits on the screen. */
const NO_AI_SHORT: Partial<Record<NonNullable<AgentAi["reason"]>, string>> = {
  no_key: "Sem IA · conecte uma no app",
  no_computer: "Sem computador · conecte no app",
  not_signed_in: "IA sem login no computador",
  computer_away: "Computador fora do ar",
  computer_failed: "Computador com problema",
  cli_missing: "IA não instalada no computador",
  cli_failed: "IA do computador com erro",
  plan_limit: "Plano no limite",
  model_limit: "Modelo no limite",
  plan_not_shared: "Plano só do dono · conecte o seu",
  plans_not_yours: "Plano de outra pessoa · conecte o seu",
  runner_outdated: "Atualize o programa do computador",
  commands_off: "Comandos desligados no computador",
  account_on_hold: "Conta da IA em espera",
};

/**
 * Why an agent can't answer the person now, in the app's words (`chat.body.no_ai_<reason>`, first person, as the
 * agent's card in the conversation says it), with the short line for under its face. Null: it can think.
 */
export function noAiWords(ai: AgentAi, model: string): { short: string; full: string } | null {
  if (ai.state !== "no_ai") return null;
  const vars: Record<string, string> = {
    model,
    ...(ai.own ? { brain: BRAIN_NAMES[ai.own] } : {}),
    ...(ai.plan ? { plan: ai.plan } : {}),
    ...(ai.owner ? { owner: ai.owner } : {}),
  };
  const key = ai.reason ? `chat.body.no_ai_${ai.reason}` : "chat.body.no_ai";
  const said = serverText("pt-BR", key, vars);
  return {
    short: (ai.reason && NO_AI_SHORT[ai.reason]) || "Sem IA · conecte uma no app",
    full: said === key ? serverText("pt-BR", "chat.body.no_ai") : said,
  };
}

/**
 * A sticker or a GIF an agent sent (ADR 0091) in the gadget's words: a short line for the screen and, for a sticker,
 * its mood (`sticker`), which the Charm draws on the agent's own face. A GIF has no picture on the gadget, only its
 * title. The line is the message's own words when it has any. Null: the message carries no media.
 */
export function mediaWords(
  meta: Record<string, unknown> | null | undefined,
  body: string,
): { text: string; sticker?: string } | null {
  const media = mediaOf(meta);
  if (!media) return null;
  const said = speakable(body);
  if (media.kind === "sticker") return { text: said || "Mandou uma figurinha", sticker: media.mood };
  const title = speakable(media.title);
  return { text: said || (title ? `Mandou um GIF: ${title}` : "Mandou um GIF") };
}

/** The agent's own reactions to a message that the gadget hasn't shown yet (`seen` holds `messageId:reaction`). */
export function freshReactions(reactions: ReactionCount[], agentId: string, messageId: string, seen: Set<string>) {
  return reactions
    .filter((r) => r.agentIds.includes(agentId) && !seen.has(`${messageId}:${r.reaction}`))
    .map((r) => r.reaction);
}

export function createGadgetSockets(deps: GadgetSocketDeps) {
  // Watches the firmware repository: a new version is said once to every Charm connected (on any replica, through
  // the control topic) and to their people in the app; a Charm that connects later hears it on connecting.
  let seenFirmware: string | null = null;
  const watchFirmware = async () => {
    const version = await deps.firmware?.latestVersion();
    if (!version) return;
    const first = seenFirmware === null;
    if (version === seenFirmware) return;
    seenFirmware = version;
    if (first) return void (await deps.notifyFirmware?.(version));
    await deps.pubsub.publish(GADGET_CONTROL_TOPIC, { type: "gadget.firmware", version });
    await deps.notifyFirmware?.(version);
  };
  if (deps.firmware?.enabled) {
    setTimeout(() => void watchFirmware().catch(() => undefined), 30_000).unref?.();
    setInterval(() => void watchFirmware().catch(() => undefined), FIRMWARE_WATCH_MS).unref?.();
  }
  const { db, pubsub, log } = deps;

  /**
   * Whether an agent can think for this gadget's person now, and if not why (null: it can, or nobody asks). Before
   * its AI, the plan it thinks with: one that answers only its owner keeps everyone else out (`replyAllowsSql`, which
   * `canTalkTo` leaves to the run's start), and the apps say so before a message is sent (`planOwnerOnlyText`). Such a
   * message starts no run, so the gadget refuses it (`keptOut`) instead of waiting on an answer that never comes.
   */
  const aiOf = async (gadget: GadgetRow, agentId: string) => {
    const status = deps.aiStatus?.();
    if (!status) return null;
    const [row] = await db
      .select({ agent: schema.agents, replies: replyAllowsSql("agents", sql`${gadget.userId}`) })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, gadget.orgId), eq(schema.agents.id, agentId)));
    if (!row) return null;
    const agent = row.agent;
    if (!row.replies && agent.ownerUserId !== gadget.userId) {
      const [plan] = agent.brainAccountId
        ? await db
            .select({ owner: schema.machineAccounts.createdBy })
            .from(schema.machineAccounts)
            .where(eq(schema.machineAccounts.id, agent.brainAccountId))
        : [];
      const g = agentGrammar(agent.name);
      const [owner] =
        plan?.owner && plan.owner === agent.ownerUserId
          ? await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, plan.owner))
          : [];
      const first = owner?.name.split(" ")[0] ?? "";
      return {
        keptOut: true,
        short: first ? `Só atende ${first}` : "Plano só do dono",
        full: first
          ? serverText("pt-BR", "audience.plan.only", { name: g.name, owner: first }, g.context)
          : serverText("pt-BR", "audience.notice.planOwnerOnly", { name: g.name }, g.context),
      };
    }
    try {
      return noAiWords(await agentAiState(status, agent, undefined, gadget.userId), agent.model);
    } catch {
      return null;
    }
  };

  const sendAgents = async (ws: GadgetSocket, gadget: GadgetRow, type: "ready" | "agents") => {
    const peers = await gadgetPeers(db, gadget);
    const noAi = await Promise.all(peers.map(async (p) => (await aiOf(gadget, p.agentId))?.short ?? ""));
    const [org] = await db
      .select({ name: schema.organizations.name, accent: schema.organizations.accent })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, gadget.orgId));
    const [person] = await db
      .select({ name: schema.users.name })
      .from(schema.users)
      .where(eq(schema.users.id, gadget.userId));
    const agents = peers.map((p, i) => agentFrame(p, isAccentHex(org?.accent) ? org.accent : null, noAi[i] ?? ""));
    if (type === "agents") return send(ws, { type, agents });
    // Opus on the way up too, where this host has libopus (`loadOpus`): the gadget then sends a tenth of the bytes.
    const inputOpus = await loadOpus();
    if (ws.data.session) ws.data.session.inputOpus = inputOpus;
    const listen = inputOpus ? ["opus"] : [];
    // The voices an agent may speak in are listed once per ten minutes: read now, not under the first reply's wait.
    void deps.agentVoices?.().catch(() => undefined);
    const zone = await personTimezone(db, gadget.orgId, gadget.userId);
    const session = ws.data.session;
    const capture = session?.capture ?? captureFlagsOf([], false);
    send(ws, {
      type,
      person: person?.name ?? "",
      org: org?.name ?? "",
      agents,
      listen,
      features: [...SERVER_FEATURES, ...(session?.calls ? ["call"] : []), ...captureFeatures(capture)],
      tz: { zone, posix: posixTz(zone) },
      ...captureReady(capture),
    });
  };

  const agentVoice = async (orgId: string, agentId: string) => {
    const [row] = await db
      .select({ voice: schema.agents.voice })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)));
    const voice = row?.voice ?? undefined;
    if (!voice || !deps.agentVoices) return voice;
    // A voice the provider in use doesn't list (left by another provider) speaks in the server's voice instead.
    const listed = await deps.agentVoices().catch(() => null);
    const ids = listed?.voices.map((v) => v.id) ?? [];
    return ids.length && !ids.includes(voice) ? undefined : voice;
  };

  /** The agent's name, and its first word: what the person calls it by in a call ("pode desligar, Clara"). */
  const agentNames = async (orgId: string, agentId: string) => {
    const [row] = await db
      .select({ name: schema.agents.name, handle: schema.agents.handle })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)));
    return row ? [row.name, row.name.split(/\s+/)[0] ?? "", row.handle] : [];
  };

  const endCall = (ws: GadgetSocket, s: GadgetSession, by: "agent" | "person" | "drop" | "server", text = "") => {
    s.dialing = undefined;
    const call = s.call;
    if (!call) return;
    s.call = undefined;
    s.turn = null;
    s.talk = null;
    s.talkDecoder?.close();
    s.talkDecoder = null;
    call.close(by);
    if (by === "agent" || by === "server") send(ws, { type: "call.end", agentId: call.agentId, by, text });
  };

  /**
   * Shows a reply and speaks it. `sticker` (an optional field of the frame, old firmware ignores it) is the mood of a
   * sticker the agent sent; `mute` is for a line the server wrote (a sticker with no words), shown and never spoken.
   * In a call, `endsCall` is the reply's hang-up (`end_call`): asked by the person, the call ends once it is heard;
   * by the agent alone, only when the reply asks nothing.
   */
  const speak = async (
    ws: GadgetSocket,
    s: GadgetSession,
    agentId: string,
    kind: "reply" | "ask",
    body: string,
    extra: { sticker?: string; mute?: boolean; endsCall?: CallEnder | null; turn?: number | null } = {},
    call?: GadgetCall,
    signal?: AbortSignal,
  ) => {
    if (signal?.aborted) return;
    const said = speakable(body);
    const text = cut(said, MAX_SPOKEN);
    const hangUp =
      !!call &&
      kind === "reply" &&
      (extra.endsCall === "person" || (extra.endsCall === "agent" && !hasQuestionMark(said)));
    if (call && !text) {
      if (hangUp) return endCall(ws, s, "agent");
      return send(ws, { type: "failed", agentId, text: "Resposta sem fala · peça para repetir" });
    }
    if (!text) return;
    // The first thing said after the person spoke closes that turn's timings.
    const textAt = performance.now();
    const turn = s.turn && textAt - s.turn.endAt < TURN_MAX_MS ? s.turn : null;
    s.turn = null;
    const closeTurn = (voice?: { firstAt?: number; endAt: number }) => {
      if (turn) log.info("gadget turn", { chars: text.length, ...turnTimings(turn, textAt, voice) });
    };
    const voiceOut = extra.mute ? null : deps.voiceOut();
    // Each agent in its own voice, when it has one; else the voice the server chose.
    const voice = voiceOut && s.speak && s.gadget ? await agentVoice(s.gadget.orgId, agentId) : undefined;
    if (call && (!voiceOut || !s.speak))
      return endCall(ws, s, "server", "Ative a voz no Charm e no servidor e ligue de novo");
    if (s.stream && voiceOut && s.speak) {
      const opus = s.opus ? await loadOpus() : null;
      if (signal?.aborted) return;
      const spoken = await speakStreamed(ws, agentId, kind, text, voiceOut, opus, voice, extra.sticker, call, signal);
      if (call && !signal?.aborted) {
        if (!spoken.complete) return endCall(ws, s, "server", "Falha na voz · confira a conexão e ligue de novo");
        call.quiet(spoken.endAt + spoken.remaining, false);
        if (hangUp)
          call.finish(() => endCall(ws, s, "agent"), spoken.remaining, { turn: extra.turn, by: extra.endsCall ?? "" });
      }
      return closeTurn(spoken);
    }
    let audio: Uint8Array | null = null;
    if (voiceOut && s.speak) {
      try {
        audio = await voiceOut.speak(text, { sampleRate: RATE, voice });
      } catch (error) {
        log.warn("gadget voice failed", { error: String(error), agentVoice: !!voice });
        // The agent's own voice refused: the server's voice, so the reply is still heard.
        if (voice) audio = await voiceOut.speak(text, { sampleRate: RATE }).catch(() => null);
      }
    }
    send(ws, {
      type: "reply",
      agentId,
      kind,
      text,
      audio: audio?.byteLength ?? 0,
      rate: RATE,
      ...(extra.sticker ? { sticker: extra.sticker } : {}),
    });
    if (audio) {
      for (let i = 0; i < audio.byteLength && ws.readyState === 1; i += AUDIO_FRAME) {
        ws.send(audio.subarray(i, i + AUDIO_FRAME));
      }
    }
    send(ws, { type: "reply.end", agentId });
    closeTurn(audio ? { endAt: performance.now() } : undefined);
  };

  /**
   * The text at once, then the voice in pieces as the speech service makes them: the gadget starts speaking about a
   * second after the reply is written. A failure midway ends what was said; the text is already on the screen.
   */
  const speakStreamed = async (
    ws: GadgetSocket,
    agentId: string,
    kind: "reply" | "ask",
    text: string,
    voiceOut: VoiceOut,
    opus: Opus | null,
    voice?: string,
    sticker?: string,
    call?: GadgetCall,
    signal?: AbortSignal,
  ) => {
    const encoder = opus?.encoder(RATE) ?? null;
    // About 15 characters a second spoken: the gadget pages the text along until the real length is known.
    send(ws, {
      type: "reply",
      agentId,
      kind,
      text,
      audio: -1,
      rate: RATE,
      estMs: Math.round(text.length * 66),
      ...(sticker ? { sticker } : {}),
      ...(encoder ? { format: "opus", frameMs: OPUS_FRAME_MS } : {}),
    });
    const started = performance.now();
    let samples = 0;
    let wire = 0;
    let first = 0;
    let complete = false;
    let playsUntil = 0;
    // PCM waiting to fill a frame: an Opus packet or a binary frame of PCM.
    const frameBytes = encoder ? encoder.frameSamples * 2 : AUDIO_FRAME;
    let pending = new Uint8Array(0);
    const flush = (all: boolean) => {
      while (pending.byteLength >= frameBytes || (all && pending.byteLength > 0)) {
        const n = Math.min(frameBytes, pending.byteLength);
        const piece = pending.slice(0, n);
        pending = pending.subarray(n);
        samples += n / 2;
        const out = encoder ? encoder.encode(new Int16Array(piece.buffer, 0, Math.floor(n / 2))) : piece;
        wire += out.byteLength;
        if (ws.readyState === 1 && !signal?.aborted) {
          const now = performance.now();
          if (!first) {
            first = now - started;
            call?.reply(now);
          }
          playsUntil = Math.max(now, playsUntil) + (n / 2 / RATE) * 1000;
          ws.send(out);
        }
      }
    };
    try {
      for await (const pcm of voiceOut.stream(text, { sampleRate: RATE, voice, signal })) {
        if (ws.readyState !== 1 || signal?.aborted) break;
        const joined = new Uint8Array(pending.byteLength + pcm.byteLength);
        joined.set(pending, 0);
        joined.set(pcm, pending.byteLength);
        pending = joined;
        flush(false);
      }
      if (!signal?.aborted) flush(true);
      complete = wire > 0 && !signal?.aborted;
    } catch (error) {
      if (!signal?.aborted) log.warn("gadget voice failed", { error: String(error) });
    } finally {
      encoder?.close();
    }
    const audioMs = Math.round((samples / RATE) * 1000);
    log.info("gadget voice", {
      chars: text.length,
      format: encoder ? "opus" : "pcm16",
      firstMs: Math.round(first),
      totalMs: Math.round(performance.now() - started),
      audioMs,
      kbytes: Math.round(wire / 1024),
      kbps: audioMs ? Math.round((wire * 8) / audioMs) : 0,
    });
    send(ws, { type: "reply.end", agentId, audio: wire });
    const endAt = performance.now();
    return {
      firstAt: first ? started + first : undefined,
      endAt,
      complete,
      remaining: Math.max(0, playsUntil - endAt),
    };
  };

  /** An agent's working line in the person's words (the apps' `agentStatusText`), or "" for none. */
  const lineText = (line: AgentStatusLine | null): string => {
    if (!line) return "";
    if (line.text) return line.text;
    if (!line.kind) return "";
    const key = `presence.agent.${line.kind}`;
    const text = serverText("pt-BR", key, { subject: line.subject ?? "" });
    return text === key ? "" : text;
  };

  const sendLine = (ws: GadgetSocket, s: GadgetSession, agentId: string, text: string) => {
    if (s.lines.get(agentId) === text) return;
    s.lines.set(agentId, text);
    send(ws, { type: "status", agentId, text });
  };

  /** The workspace said an agent's line changed: the gadget's person reads it as the apps show it to them. */
  const refreshLine = async (ws: GadgetSocket, s: GadgetSession, agentId: string) => {
    const gadget = s.gadget;
    if (!gadget || !s.peers.has(agentId)) return;
    // While the person asked this agent to call them on the Charm (ADR 0295), its face says so when nothing else shows.
    const calls = (await reaches(s, agentId)) ? CALLS_HERE_LINE : "";
    if (!(await held(s, agentId))) return sendLine(ws, s, agentId, calls);
    const all = await agentStatuses(db, gadget.userId, gadget.orgId);
    const view = all.find((v) => v.agentId === agentId);
    const work = view?.working || view?.status?.by === "wait" ? lineText(view?.status ?? null) : "";
    sendLine(ws, s, agentId, work || calls);
  };

  const kindOf = gadgetMessageKind;

  /**
   * A run of the person's that ended without an answer, in the app's words: with no AI, why (as the agent's card says
   * it); otherwise its failure as the run's history words it (`routines.code.<code>`). Null: a stop the person made.
   */
  const failureOf = async (gadget: GadgetRow, agentId: string, event: RealtimeEvent) => {
    const error = typeof event.error === "string" ? event.error : "";
    if (error === "canceled") return null;
    if (error === "no_ai") {
      const words = await aiOf(gadget, agentId);
      return { title: "Sem IA", text: words?.full ?? serverText("pt-BR", "chat.body.no_ai") };
    }
    const code = typeof event.errorCode === "string" ? event.errorCode.replace(/^run\./, "") : "";
    const params = (event.errorParams ?? {}) as Record<string, string>;
    const key = `routines.code.${code}`;
    const said = code ? serverText("pt-BR", key, params) : key;
    return { title: "Não respondeu", text: said === key ? serverText("pt-BR", "routines.code.our_error") : `${said}.` };
  };

  const onChannelEvent = async (ws: GadgetSocket, s: GadgetSession, agentId: string, event: RealtimeEvent) => {
    const gadget = s.gadget;
    if (!gadget) return;
    const by = typeof event.agentId === "string" ? event.agentId : null;
    if (event.type === "agent.work") {
      const work = event.work as { title?: string; status?: string; nextUpdateAt?: string | null } | undefined;
      if (by !== agentId || !work || !(await held(s, agentId))) return;
      send(ws, {
        type: "work",
        agentId,
        title: work.title ?? "",
        live: work.status === "live" || work.status === "queued",
        next: work.nextUpdateAt ?? null,
      });
      return;
    }
    if (event.type === "agent.thinking" || (event.type === "agent.run" && event.status === "running")) {
      if (by === agentId && !event.background && (await held(s, agentId))) {
        s.busy.add(agentId);
        if (s.turn) s.turn.thinkAt ??= performance.now();
        send(ws, { type: "agent", agentId, state: "thinking" });
      }
      return;
    }
    if (event.type === "agent.typing") {
      if (by === agentId && (await held(s, agentId))) {
        s.busy.add(agentId);
        send(ws, { type: "agent", agentId, state: "typing" });
      }
      return;
    }
    if (
      event.type === "run.finished" &&
      event.status === "failed" &&
      by === agentId &&
      !event.background &&
      (await held(s, agentId))
    ) {
      const failed = await failureOf(gadget, agentId, event);
      if (failed) send(ws, { type: "failed", agentId, ...failed });
    }
    // Whether it can think may have changed (an AI connected, a computer away): the list says it under its face.
    if (event.type === "run.finished" && by === agentId && !event.background && deps.aiStatus) {
      void sendAgents(ws, gadget, "agents").catch(() => undefined);
    }
    // They asked to hang up and the turn ended with no reply to speak (a pass, a failure, a stop): the call ends all the
    // same, after what is being said and the grace, unless they speak again. A reply ends it itself (`speak`).
    // The turn is the one the run answers (its trigger's `meta.via.turn`), never the call's count now.
    const asked = s.call;
    const unanswered = event.passed === true || event.status === "failed" || event.status === "canceled";
    if (
      event.type === "run.finished" &&
      unanswered &&
      by === agentId &&
      asked?.agentId === agentId &&
      asked.askedToEnd !== null &&
      !event.background &&
      typeof event.runId === "string"
    ) {
      const turn = await callTurnOfRun(gadget.orgId, event.runId, asked);
      if (turn !== null && turn === asked.askedToEnd) hangUpAfter(ws, s, asked, turn, "person:unanswered");
    }
    if (event.type === "agent.idle" || event.type === "run.finished") {
      if (by === agentId && s.busy.delete(agentId)) {
        send(ws, { type: "agent", agentId, state: "idle" });
        sendLine(ws, s, agentId, (await reaches(s, agentId)) ? CALLS_HERE_LINE : "");
      }
      return;
    }
    if (event.type === "approval.created" || event.type === "approval.decided") {
      const view = event.approval as ApprovalView | undefined;
      if (!view || view.agentId !== agentId) return;
      if (view.status !== "pending") return closeDecision(ws, s, view.id, true, "");
      if (await asksHere(s, agentId)) showDecision(ws, s, decisionOfApproval(view));
      return;
    }
    if (event.type === "message.reactions" && typeof event.messageId === "string") {
      await showReaction(ws, s, agentId, event.messageId, (event.reactions as ReactionCount[] | undefined) ?? []);
      return;
    }
    if (event.type !== "message.created" || typeof event.messageId !== "string") return;
    const [message] = await db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.id, event.messageId), isNull(schema.messages.deletedAt)));
    if (!message || !s.channels.has(message.channelId)) return;
    if (message.authorUserId === gadget.userId) {
      const viaGadget = (message.meta?.via as { gadgetId?: unknown } | undefined)?.gadgetId === gadget.id;
      s.held.set(agentId, viaGadget);
      // What the person said from here, once the server's speech engine made it text.
      if (viaGadget && message.meta?.voice) {
        const via = message.meta.via as { callId?: string; turn?: number };
        if (via.callId) {
          const call = s.call;
          if (!call || via.callId !== call.id || typeof via.turn !== "number") return;
          // What they said, read by its own turn: a request marks the reply that ends the call (`end_call` or not),
          // real speech after a goodbye keeps the call, a courtesy keeps nothing.
          const kind = heardKind(message.body, await agentNames(gadget.orgId, agentId));
          if (s.call !== call) return;
          call.heard(via.turn, kind, message.body.length);
          if (via.turn !== call.turn || call.output.signal.aborted) return;
        }
        if (s.turn) s.turn.heardAt ??= performance.now();
        send(ws, { type: "heard", agentId, text: message.body });
      }
      if (!viaGadget && s.busy.delete(agentId)) {
        send(ws, { type: "agent", agentId, state: "idle" });
        sendLine(ws, s, agentId, "");
      }
      // Talking to the agent from the app ends "call me on the Charm" (ADR 0295): its face stops saying it.
      if (!viaGadget) await refreshLine(ws, s, agentId);
      return;
    }
    if (message.authorAgentId !== agentId) return;
    // What the agent asks of the person goes to the Charm only on the Charm's way (ADR 0295): their last word here
    // came from it, or they asked the agent to call them there. Asked while they wrote from the app, it stays there.
    // In a thread of the DM (its own work, in the background too) the same rule holds, and the card says which thread.
    const asks = await asksHere(s, agentId);
    const card = await decisionOfCard(gadget.orgId, agentId, message.id, message.meta);
    const where = asks ? await threadWhere(db, gadget.orgId, message.threadId) : null;
    if (card) {
      if (asks) showDecision(ws, s, placed(card, where));
      return;
    }
    if (asks) await kinds.ofMessage(ws, s, message, where);
    if (message.threadId) return;
    // Only a conversation held from the gadget speaks on it: when the person's last word there came from the app,
    // they read the reply where they are.
    const call = s.call?.agentId === agentId ? s.call : undefined;
    const signal = call?.output.signal;
    const answers = await replyOf(gadget, message.channelId, message.createdAt, { call, runId: message.agentRunId });
    // In a call, the turn the reply answers is its run's (`meta.via.turn`), never the call's count now.
    const endsCall = call
      ? (endsCallOf(message.meta) ??
        (answers.turn !== null && call.askedToEnd === answers.turn ? ("person" as const) : null))
      : null;
    if (call)
      log.info("gadget call reply", {
        callId: call.id,
        turn: answers.turn,
        live_turn: call.turn,
        chars: message.body.length,
        ends_call: endsCall,
        asked_to_end: call.askedToEnd,
        spoken: answers.here && !signal?.aborted,
      });
    if (!answers.here || signal?.aborted) {
      // Not spoken (a newer turn, the person's tap over it): a request to hang up still ends the call.
      if (call && endsCall === "person" && answers.turn !== null && answers.turn === call.askedToEnd)
        hangUpAfter(ws, s, call, answers.turn, "person:unspoken");
      if (!answers.here) return;
    }
    const kind = kindOf(message.meta);
    if (kind === "hidden") return;
    if (kind === "progress") {
      sendLine(ws, s, agentId, cut(speakable(message.body), 160));
      return;
    }
    // A sticker or a GIF the agent sent: its words on the screen, the sticker drawn on the agent's face. Only a
    // sticker's own text is spoken; the line the server writes for one with no words is not.
    const media = mediaWords(message.meta, message.body);
    const spoken = {
      ...(media && !speakable(message.body) ? { mute: true, sticker: media.sticker } : { sticker: media?.sticker }),
      // An answer to speech the Charm kept offline may find the person elsewhere: shown there, not said aloud.
      ...(answers.queued ? { mute: true } : {}),
      endsCall,
      turn: answers.turn,
    };
    s.speaking = s.speaking
      .then(() => speak(ws, s, agentId, kind, media?.text ?? message.body, spoken, call, signal))
      .catch(() => undefined);
  };

  /**
   * The agent reacted to what the person said from this gadget (a 👍 instead of, or before, words): the reaction opens
   * as a reply with no voice, as the app shows it under the message. Each reaction once.
   */
  const showReaction = async (
    ws: GadgetSocket,
    s: GadgetSession,
    agentId: string,
    messageId: string,
    reactions: ReactionCount[],
  ) => {
    const gadget = s.gadget;
    if (!gadget) return;
    const fresh = freshReactions(reactions, agentId, messageId, s.reacted);
    if (fresh.length === 0) return;
    const [message] = await db
      .select({
        channelId: schema.messages.channelId,
        authorUserId: schema.messages.authorUserId,
        meta: schema.messages.meta,
      })
      .from(schema.messages)
      .where(and(eq(schema.messages.id, messageId), isNull(schema.messages.deletedAt)));
    if (!message || !s.channels.has(message.channelId) || message.authorUserId !== gadget.userId) return;
    if ((message.meta?.via as { gadgetId?: unknown } | undefined)?.gadgetId !== gadget.id) return;
    for (const r of fresh) s.reacted.add(`${messageId}:${r}`);
    const text = fresh.join(" ");
    s.speaking = s.speaking
      .then(() => {
        send(ws, { type: "reply", agentId, kind: "reply", text, audio: 0, rate: RATE });
        send(ws, { type: "reply.end", agentId });
      })
      .catch(() => undefined);
  };

  const { decisionOfApproval, decisionOfCard, showDecision, closeDecision, decide, loadSeen } = createGadgetDecisions<
    GadgetSocket,
    GadgetSession
  >({
    db,
    pubsub,
    log,
    send,
    decisions: deps.decisions,
    handlers: kindHandlers(() => ({ aiStatus: deps.aiStatus?.(), ...deps.kinds?.() })),
    newKinds: NEW_KINDS,
  });

  /** Notices, focus, places and the morning card (ADR 0322). */
  const avisos = createGadgetAvisos<GadgetSocket>({ db, log, send });

  /** How the new kinds reach the Charm: from held conversations' cards, and from what waits on its person anywhere. */
  const kinds = createKindFlows<GadgetSocket, GadgetSession>({
    db,
    pubsub,
    log,
    extras: () => ({ aiStatus: deps.aiStatus?.(), ...deps.kinds?.() }),
    show: showDecision,
    close: closeDecision,
    approval: decisionOfApproval,
    card: (orgId, agentId, messageId, meta) => decisionOfCard(orgId, agentId, messageId, meta),
    reaches: (s, agentId, channelId, at) => onCharmsWay(s, agentId, channelId, at),
  });

  /**
   * What waits on the person and was asked on the Charm's way, sent again when it connects (ADR 0295): still open in the
   * app now (each kind reads its own state: answered, decided, expired or gone is not sent), and asked while their
   * conversation with that agent was held from this Charm, or while they had asked it to call them here. Nothing else:
   * a restart never brings back what other agents asked, or what was asked while they wrote from the app.
   */
  const pendingDecisions = async (ws: GadgetSocket, s: GadgetSession) => {
    const gadget = s.gadget;
    if (!gadget) return;
    const now = new Date();
    for (const [channelId, { agentId }] of s.channels) {
      const waiting = await db
        .select({ id: schema.approvals.id, createdAt: schema.approvals.createdAt })
        .from(schema.approvals)
        .where(
          and(
            eq(schema.approvals.orgId, gadget.orgId),
            eq(schema.approvals.channelId, channelId),
            eq(schema.approvals.agentId, agentId),
            eq(schema.approvals.status, "pending"),
            gte(schema.approvals.expiresAt, now),
          ),
        )
        .orderBy(desc(schema.approvals.createdAt))
        .limit(3);
      for (const row of waiting) {
        if (!(await onCharmsWay(s, agentId, channelId, row.createdAt))) continue;
        const view = await getApproval(db, gadget.userId, gadget.orgId, row.id).catch(() => null);
        if (view?.status === "pending") showDecision(ws, s, decisionOfApproval(view));
      }
      const cards = await db
        .select({
          id: schema.messages.id,
          meta: schema.messages.meta,
          threadId: schema.messages.threadId,
          createdAt: schema.messages.createdAt,
        })
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.orgId, gadget.orgId),
            eq(schema.messages.channelId, channelId),
            eq(schema.messages.authorAgentId, agentId),
            isNull(schema.messages.deletedAt),
            gte(schema.messages.createdAt, new Date(now.getTime() - 24 * 3600_000)),
          ),
        )
        .orderBy(desc(schema.messages.createdAt))
        .limit(30);
      for (const m of cards) {
        if (!(await onCharmsWay(s, agentId, channelId, m.createdAt))) continue;
        const where = await threadWhere(db, gadget.orgId, m.threadId);
        const d = await decisionOfCard(gadget.orgId, agentId, m.id, m.meta);
        if (d) showDecision(ws, s, placed(d, where));
        else await kinds.ofMessage(ws, s, { id: m.id, authorAgentId: agentId, meta: m.meta }, where);
      }
    }
    // What waits on the person from wherever it was asked, besides these conversations, by the same rule.
    await kinds.resend(ws, s);
  };

  /** Since when the person asked this agent to call them on their Charm (ADR 0295), or null. */
  const reachSince = async (s: GadgetSession, agentId: string) =>
    s.gadget ? charmReachSince(db, s.gadget.orgId, s.gadget.userId, agentId, pubsub) : null;

  /** Whether the person asked this agent to call them on their Charm, and has not talked to it elsewhere since. */
  const reaches = async (s: GadgetSession, agentId: string) => (await reachSince(s, agentId)) !== null;

  /**
   * Whether what an agent asked of the person goes to this Charm (ADR 0295). `channelId`: where it was asked (null for
   * work in the background, a mission); `at`: when, for what is sent again as the Charm connects (now otherwise). On
   * the Charm's way: asked while the person had asked the agent to call them here, or in their DM with that agent (a
   * thread of it too) while their last word there came from this Charm.
   */
  const onCharmsWay = async (s: GadgetSession, agentId: string, channelId: string | null, at?: Date) => {
    const gadget = s.gadget;
    if (!gadget) return false;
    const since = await reachSince(s, agentId);
    if (since && (!at || since <= at)) return true;
    if (channelId === null || s.channels.get(channelId)?.agentId !== agentId) return false;
    return at ? fromThisGadget(gadget, channelId, at) : held(s, agentId);
  };

  /**
   * Whether what an agent asks in the person's DM with it goes to this Charm (ADR 0295): the Charm is a way to talk, not
   * a mirror of the chat. Only when their last word there came from this Charm, or they asked the agent to call them
   * on it.
   */
  const asksHere = async (s: GadgetSession, agentId: string) => (await held(s, agentId)) || (await reaches(s, agentId));

  /** Whether the person's conversation with an agent is held from this gadget now (cached until they write again). */
  const held = async (s: GadgetSession, agentId: string): Promise<boolean> => {
    const known = s.held.get(agentId);
    if (known !== undefined) return known;
    const gadget = s.gadget;
    const channelId = [...s.channels].find(([, c]) => c.agentId === agentId)?.[0];
    if (!gadget || !channelId) return false;
    const yes = await fromThisGadget(gadget, channelId, new Date());
    s.held.set(agentId, yes);
    return yes;
  };

  /** Whether the person's last message in the DM before `at` was sent from this gadget (its `meta.via`). */
  const fromThisGadget = async (gadget: GadgetRow, channelId: string, at: Date) =>
    (await replyOf(gadget, channelId, at)).here;

  /**
   * Whether an agent's message at `at` speaks on this gadget: the person's last message before it came from here and,
   * in a call, is the call's latest turn and the trigger of the run that wrote it. `turn` is that message's own turn
   * (`meta.via.turn`), whether it speaks or not.
   */
  const replyOf = async (
    gadget: GadgetRow,
    channelId: string,
    at: Date,
    reply?: { call?: GadgetCall; runId: string | null },
  ): Promise<{ here: boolean; turn: number | null; queued: boolean }> => {
    const [last] = await db
      .select({ id: schema.messages.id, meta: schema.messages.meta })
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.orgId, gadget.orgId),
          eq(schema.messages.channelId, channelId),
          eq(schema.messages.authorUserId, gadget.userId),
          lte(schema.messages.createdAt, at),
          isNull(schema.messages.deletedAt),
        ),
      )
      .orderBy(desc(schema.messages.createdAt))
      .limit(1);
    const via = last?.meta?.via as { gadgetId?: unknown; callId?: string; turn?: number; queued?: unknown } | undefined;
    const turn = reply?.call && via?.callId === reply.call.id && typeof via.turn === "number" ? via.turn : null;
    // Said while the Charm was offline (ADR 0320): its answer is shown there and never spoken.
    const queued = via?.queued === true;
    if (reply && (via?.callId !== reply.call?.id || (reply.call && via?.turn !== reply.call.turn)))
      return { here: false, turn, queued };
    if (reply?.call && reply.runId) {
      const r = schema.agentRuns;
      const [run] = await db
        .select({ trigger: r.triggerMessageId })
        .from(r)
        .where(and(eq(r.orgId, gadget.orgId), eq(r.id, reply.runId)));
      if (!run || run.trigger !== last?.id) return { here: false, turn: null, queued };
    }
    return { here: via?.gadgetId === gadget.id, turn, queued };
  };

  /** The turn of `call` a run answers: its trigger message's `meta.via.turn`, or null when it is not the call's. */
  const callTurnOfRun = async (orgId: string, runId: string, call: GadgetCall) => {
    const r = schema.agentRuns;
    const m = schema.messages;
    const [row] = await db
      .select({ meta: m.meta })
      .from(r)
      .innerJoin(m, eq(m.id, r.triggerMessageId))
      .where(and(eq(r.orgId, orgId), eq(r.id, runId), eq(m.orgId, orgId)));
    const via = row?.meta?.via as { callId?: string; turn?: number } | undefined;
    return via?.callId === call.id && typeof via.turn === "number" ? via.turn : null;
  };

  /** The person asked to hang up in turn `turn` and no spoken reply will: the call ends after what is being said. */
  const hangUpAfter = (ws: GadgetSocket, s: GadgetSession, call: GadgetCall, turn: number, by: string) => {
    void s.speaking.then(() => {
      if (s.call === call && !call.ending && call.askedToEnd === turn)
        call.finish(() => endCall(ws, s, "agent"), 0, { turn, by });
    });
  };

  /** Follows the person's DM with an agent (once). */
  const follow = (ws: GadgetSocket, s: GadgetSession, agentId: string, channelId: string) => {
    if (s.channels.has(channelId)) return;
    const unsub = pubsub.subscribe(channelTopic(channelId), (event) => {
      void kinds.onChannelEvent(ws, s, event).catch(() => undefined);
      void onChannelEvent(ws, s, agentId, event).catch((error) =>
        log.warn("gadget event failed", { error: String(error) }),
      );
    });
    s.channels.set(channelId, { agentId, unsub });
  };

  const select = async (ws: GadgetSocket, s: GadgetSession, agentId: string) => {
    if (!s.gadget) return;
    try {
      const { channelId } = await gadgetChannel(db, s.gadget, agentId);
      if (s.call || s.dialing) return;
      follow(ws, s, agentId, channelId);
      s.agentId = agentId;
      s.channelId = channelId;
      send(ws, { type: "selected", agentId });
    } catch {
      send(ws, { type: "error", code: "agent_unavailable", message: "This agent can't talk to you from here." });
    }
  };

  /** Every DM the person already has with one of the gadget's agents: their replies reach the gadget too. */
  const followAll = async (ws: GadgetSocket, s: GadgetSession, gadget: GadgetRow) => {
    const peers = await gadgetPeers(db, gadget);
    s.peers = new Set(peers.map((p) => p.agentId));
    const dms = await listDms(db, gadget.userId, gadget.orgId);
    for (const dm of dms) {
      if (dm.with.type === "agent" && s.peers.has(dm.with.id)) follow(ws, s, dm.with.id, dm.channelId);
    }
    for (const id of s.peers) await refreshLine(ws, s, id).catch(() => undefined);
  };

  /**
   * The last exchange with an agent, for the gadget to read again: the person's last message there from this gadget
   * (else from anywhere) and the agent's reply after it. Text only, cut short: a gadget keeps no history.
   */
  const lastExchange = async (ws: GadgetSocket, gadget: GadgetRow, agentId: string) => {
    const { channelId } = await gadgetChannel(db, gadget, agentId);
    const m = schema.messages;
    const mine = await db
      .select({ body: m.body, meta: m.meta, createdAt: m.createdAt })
      .from(m)
      .where(
        and(
          eq(m.orgId, gadget.orgId),
          eq(m.channelId, channelId),
          eq(m.authorUserId, gadget.userId),
          isNull(m.threadId),
          isNull(m.deletedAt),
        ),
      )
      .orderBy(desc(m.createdAt))
      .limit(20);
    const fromGadget = (row: (typeof mine)[number]) =>
      (row.meta?.via as { gadgetId?: unknown } | undefined)?.gadgetId === gadget.id;
    const asked = mine.find(fromGadget) ?? mine[0];
    const answers = await db
      .select({ body: m.body, meta: m.meta, createdAt: m.createdAt })
      .from(m)
      .where(
        and(
          eq(m.orgId, gadget.orgId),
          eq(m.channelId, channelId),
          eq(m.authorAgentId, agentId),
          isNull(m.threadId),
          isNull(m.deletedAt),
          ...(asked ? [gte(m.createdAt, asked.createdAt)] : []),
        ),
      )
      .orderBy(asked ? asc(m.createdAt) : desc(m.createdAt))
      .limit(20);
    const replies = answers.filter((a) => kindOf(a.meta) === "reply" || kindOf(a.meta) === "ask");
    const reply = asked ? replies.at(-1) : replies[0];
    send(ws, {
      type: "last",
      agentId,
      heard: asked ? cut(asked.body, 400) : "",
      reply: reply ? cut(speakable(reply.body), 1500) : "",
      at: (reply ?? asked)?.createdAt.toISOString() ?? null,
    });
  };

  /** The version on offer for this Charm, when it is newer than the one it runs (`offer`: it shows it on its screen). */
  const sendOffer = async (ws: GadgetSocket, s: GadgetSession) => {
    const gadget = s.gadget;
    if (!gadget || !deps.firmware) return;
    const offer = await deps.firmware.offer(gadgetBoard(gadget), gadget.firmware);
    if (!offer || !isNewer(offer.version, gadget.firmware)) {
      // It runs the newest one (it may have just installed it): its notice in the app is done.
      if (offer) await settleGadgetUpdate({ db, pubsub }, gadget).catch(() => undefined);
      return;
    }
    send(ws, { type: "offer", version: offer.version, notes: offer.notes, important: offer.important });
  };

  /**
   * The reminders a Charm keeps (ADR 0295): the open ones, nearest first, as many as it holds, after a `sync` that drops
   * the rest. `changed`: the reminder that just changed; when it is no longer open, its `cancel` goes first, which is
   * also the Charm's word that the server heard its Ok.
   */
  const sendReminders = async (ws: GadgetSocket, s: GadgetSession, gadget: GadgetRow, changed?: string) => {
    if (!s.reminders) return;
    const open = await openCharmReminders(db, gadget.orgId, gadget.userId, undefined, {
      places: avisos.takesPlaces(ws),
    });
    if (changed && !open.some((o) => o.reminder.id === changed))
      send(ws, { type: "reminder", op: "cancel", id: changed });
    send(ws, { type: "reminder", op: "sync", ids: open.map((o) => o.reminder.id) });
    for (const o of open) send(ws, reminderFrame(o.reminder, o.agentName));
  };

  const reminderAnswer = async (ws: GadgetSocket, s: GadgetSession, frame: Record<string, unknown>) => {
    const gadget = s.gadget;
    const answer = frame.answer;
    if (!gadget || typeof frame.id !== "string" || (answer !== "ok" && answer !== "snooze" && answer !== "missed"))
      return;
    const at = typeof frame.at === "string" && !Number.isNaN(Date.parse(frame.at)) ? new Date(frame.at) : null;
    // Its id is a uuid of ours: anything else names nothing here, and the Charm lets it go.
    const row = /^[0-9a-f-]{36}$/i.test(frame.id)
      ? await answerCharmReminder(db, pubsub, {
          orgId: gadget.orgId,
          userId: gadget.userId,
          id: frame.id,
          answer,
          at,
          why: typeof frame.why === "string" ? frame.why : null,
        })
      : null;
    if (!row) send(ws, { type: "reminder", op: "cancel", id: frame.id });
    log.info("gadget reminder", { gadgetId: gadget.id, answer, found: row !== null });
  };

  const hello = async (ws: GadgetSocket, s: GadgetSession, frame: Record<string, unknown>) => {
    const gadget = typeof frame.token === "string" ? await authenticateGadget(db, frame.token) : null;
    if (!gadget) {
      send(ws, { type: "error", code: "unauthorized", message: "Pair the gadget again." });
      ws.close(4401, "unauthorized");
      return;
    }
    // The version the gadget says it runs now (the row read before hello has the one before an update).
    s.gadget = typeof frame.firmware === "string" ? { ...gadget, firmware: frame.firmware } : gadget;
    s.speak = frame.speak !== false;
    s.stream = frame.stream === true;
    s.opus = Array.isArray(frame.formats) && frame.formats.includes("opus");
    const features: string[] = Array.isArray(frame.features) ? frame.features.filter((f) => typeof f === "string") : [];
    noteGadgetFeatures(gadget.id, features);
    s.calls = s.stream && features.includes("call");
    s.decides = typeof frame.firmware === "string" && firmwareAtLeast(frame.firmware, [0, 14, 1]);
    // Only a firmware that says so takes the decisions' new fields and kinds; the others get the frame they always did.
    s.decisions2 = features.includes(GADGET_FEATURE_DECISIONS2);
    s.steps = features.includes(GADGET_FEATURE_STEPS);
    s.reminders = features.includes(GADGET_FEATURE_REMINDER);
    s.capture = captureFlagsOf(features, deps.voice() !== undefined);
    s.views = features.includes(GADGET_FEATURE_VIEWS);
    avisos.hello(ws, s.gadget, features);
    await touchGadget(db, gadget.id, {
      firmware: typeof frame.firmware === "string" ? frame.firmware : undefined,
      board: typeof frame.board === "string" ? frame.board : undefined,
    });
    s.subs.push(
      pubsub.subscribe(orgTopic(gadget.orgId), (event) => {
        // Workspace broadcasts come wrapped (`publishOrgEvent`).
        const inner = event.type === "org.broadcast" ? (event.event as RealtimeEvent | undefined) : event;
        if (inner?.type === "agents.changed") {
          void sendAgents(ws, gadget, "agents").catch(() => undefined);
          void followAll(ws, s, gadget).catch(() => undefined);
        } else if (inner?.type === "agent.status" && typeof inner.agentId === "string") {
          void refreshLine(ws, s, inner.agentId).catch(() => undefined);
        }
      }),
      pubsub.subscribe(GADGET_CONTROL_TOPIC, (event) => {
        if (event.type === "gadget.revoke" && event.gadgetId === gadget.id) ws.close(4401, "removed");
        // The person's "Atualizar" in the app: their confirmation, so the gadget installs without asking again.
        if (event.type === "gadget.update" && event.gadgetId === gadget.id && typeof event.version === "string")
          send(ws, { type: "update", version: event.version });
        // "Encontrar dispositivo": the gadget sounds until it is found (its screen names who asks). Only firmware
        // that announced `features: ["find"]` gets here: the request is refused for the others.
        if (event.type === "gadget.find" && event.gadgetId === gadget.id)
          send(ws, { type: "find", who: event.who, seconds: event.seconds });
        if (event.type === "gadget.find.stop" && event.gadgetId === gadget.id) send(ws, { type: "find.stop" });
        // Its person asked to see the screen: the gadget sends one picture, nothing more.
        if (event.type === "gadget.screen" && event.gadgetId === gadget.id) send(ws, { type: "screen" });
        // A new release came out: every connected Charm hears of it, for its own board.
        if (event.type === "gadget.firmware") void sendOffer(ws, s).catch(() => undefined);
      }),
      pubsub.subscribe(userTopic(gadget.orgId, gadget.userId), (event) => {
        if (event.type === "voice.dropped") {
          const turn = typeof event.clientId === "string" ? s.call?.clips.get(event.clientId) : undefined;
          if (turn !== undefined) s.call?.dropped(turn);
          send(ws, { type: "heard", agentId: s.agentId, text: "" });
        }
        // "Call me on the Charm" turned on or off for an agent: its face says it (ADR 0295).
        if (event.type === GADGET_REACH_EVENT && typeof event.agentId === "string")
          void refreshLine(ws, s, event.agentId).catch(() => undefined);
        // A recording's minutes were posted (ADR 0320): this Charm hears of them now.
        if (event.type === CHARM_REC_DONE_EVENT && event.gadgetId === gadget.id && s.capture.rec)
          void recorder.tellDone((f) => send(ws, f), gadget).catch(() => undefined);
        if (event.type === CHARM_REMINDER_EVENT && typeof event.id === "string")
          void sendReminders(ws, s, gadget, event.id).catch((error) =>
            log.warn("gadget reminders failed", { error: String(error) }),
          );
        void kinds
          .onUserEvent(ws, s, event)
          .catch((error) => log.warn("gadget kinds failed", { error: String(error) }));
        void views
          .onUserEvent(ws, s, event)
          .catch((error) => log.warn("gadget views failed", { error: String(error) }));
        void avisos.onUserEvent(ws, event).catch((error) => log.warn("gadget notice failed", { error: String(error) }));
      }),
    );
    await sendAgents(ws, gadget, "ready");
    await followAll(ws, s, gadget);
    // What its person said "Entendi" to stays seen across reconnections and restarts (`gadget_seen`).
    await loadSeen(gadget.id).catch((error) => log.warn("gadget seen not read", { error: String(error) }));
    await pendingDecisions(ws, s).catch((error) => log.warn("gadget decisions failed", { error: String(error) }));
    await sendReminders(ws, s, gadget).catch((error) => log.warn("gadget reminders failed", { error: String(error) }));
    await views.hello(ws, s).catch((error) => log.warn("gadget views failed", { error: String(error) }));
    await avisos.connected(ws).catch((error) => log.warn("gadget notices failed", { error: String(error) }));
    void sendOffer(ws, s).catch(() => undefined);
    if (s.capture.rec) void recorder.tellDone((f) => send(ws, f), gadget).catch(() => undefined);
    log.info("gadget connected", { gadgetId: gadget.id, orgId: gadget.orgId });
  };

  const screenPart = (s: GadgetSession, part: Uint8Array) => {
    const shot = s.shot;
    if (!shot || !s.gadget) return;
    shot.parts.push(part);
    shot.got += part.byteLength;
    if (shot.got < shot.bytes) return;
    s.shot = null;
    const all = new Uint8Array(shot.got);
    let at = 0;
    for (const p of shot.parts) {
      all.set(p, at);
      at += p.byteLength;
    }
    const png = rgb565ToPng(all, shot.w, shot.h);
    noteGadgetScreen(s.gadget.id, { png, at: Date.now(), asleep: shot.asleep });
    if (deps.screenDir)
      void Bun.write(join(deps.screenDir, `${s.gadget.id}.png`), png).catch((error) =>
        log.warn("gadget screen not saved", { error: String(error) }),
      );
  };

  /** What will answer starts getting ready while the person is still speaking: a Charm says so when the button goes
   * down (`talk.begin`), and an older one when its recording arrives (`talk.start`), still ahead of the words. */
  const warmUp = (s: GadgetSession) => {
    const gadget = s.gadget;
    const now = performance.now();
    if (!deps.warm || !gadget || !s.channelId || now - s.warmedAt < WARM_ONCE_MS) return;
    s.warmedAt = now;
    deps.warm({ orgId: gadget.orgId, channelId: s.channelId, userId: gadget.userId }).catch(() => undefined);
  };

  const recorder = createRecorder({ db, pubsub, voice: deps.voice, log });

  const talkEnd = async (ws: GadgetSocket, s: GadgetSession) => {
    const endAt = performance.now();
    const call = s.call;
    const signal = call?.output.signal;
    const bytes = s.talkBytes;
    const parts = s.talk;
    s.talk = null;
    if (parts) {
      log.info("gadget speech", {
        format: s.talkDecoder ? "opus" : "pcm",
        kbytes: Math.round(s.talkWire / 1024),
        audioMs: Math.round((s.talkBytes / 2 / RATE) * 1000),
      });
    }
    s.talkDecoder?.close();
    s.talkDecoder = null;
    const gadget = s.gadget;
    const voice = deps.voice();
    const app = s.talkApp;
    s.talkApp = null;
    const capture = s.talkCapture;
    s.talkCapture = null;
    if (!parts || !gadget) return;
    // A recording's segment is no message and gets no reply: the recorder files it.
    if (capture?.kind === "segment")
      return recorder.segment((f) => send(ws, f), gadget, capture, joinedPcm(parts, bytes));
    const queued = capture;
    // Said in a shortcut: its agent hears it, whichever agent the Charm shows (ADR 0320).
    const target = call ? null : await shortcutTarget(db, gadget, app);
    const agentId = target?.agentId ?? s.agentId;
    const channelId = target?.channelId ?? s.channelId;
    // Kept on the Charm while it was offline: what refuses it names it, so the Charm drops it or keeps it to send again.
    const refuseKept = (code: string, retry: boolean, message = keptRefusal(code)) =>
      send(ws, { type: "error", code: "voice_refused", message, id: queued?.id, retry });
    if (!channelId) {
      if (queued) refuseKept("agent.none", false);
      return;
    }
    if (target) follow(ws, s, target.agentId, target.channelId);
    call?.quiet(endAt, true);
    if (!voice) {
      if (call) return endCall(ws, s, "server", "Voz indisponível · ative a voz no servidor");
      if (queued) return refuseKept("voice.unavailable", true);
      send(ws, { type: "error", code: "voice_unavailable", message: "Voice messages are off on this server." });
      return;
    }
    // A plan that answers only its owner: no run would start, so say why now, as the app does before it sends.
    const kept = agentId ? await aiOf(gadget, agentId) : null;
    if (signal?.aborted || s.call !== call) {
      // Interrupted before it was sent: nothing goes to be heard, and a hang-up it held goes on.
      if (call && s.call === call) call.noise("noise", (bytes / 2 / RATE) * 1000);
      return;
    }
    if (call && kept) return endCall(ws, s, "server", `${kept.short} · confira a IA no app`);
    if (agentId && kept && "keptOut" in kept) {
      if (queued) return refuseKept("agent.kept_out", false, kept.full);
      send(ws, { type: "failed", agentId, title: "Não te atende", text: kept.full });
      send(ws, { type: "agent", agentId, state: "idle" });
      return;
    }
    const pcm = joinedPcm(parts, bytes);
    if (pcm.byteLength < MIN_TALK_BYTES) {
      call?.quiet(endAt, false);
      call?.noise("short", (pcm.byteLength / 2 / RATE) * 1000);
      if (queued) return refuseKept("voice.bad_duration", false);
      send(ws, { type: "heard", agentId, text: "" });
      return;
    }
    // Only now is it a turn: a segment that ended as noise never moves the count its words are matched by.
    const turn = call?.sent();
    // A kept speech's own id names its clip: sent again after a lost `sent`, it is posted once.
    const clientId = queued ? `charm-q-${queued.id}` : `gadget-${crypto.randomUUID()}`;
    if (call && turn !== undefined) call.clips.set(clientId, turn);
    // Before the clip is accepted: its words may come back (`heard`) before this call returns. A kept speech is no
    // turn of the moment: nobody waits on it at the Charm.
    s.turn = queued ? null : { endAt };
    try {
      await acceptVoiceClip(voice, gadget.userId, gadget.orgId, channelId, {
        audio: wavOfPcm16(pcm, RATE),
        contentType: "audio/wav",
        durationMs: Math.round((pcm.byteLength / 2 / RATE) * 1000),
        peaks: [],
        clientId,
        // Said in one of the Charm's apps: its name goes with the words, and the agent reads what the app is for.
        // Said offline: when, for the agent to read it as said then.
        via: {
          ...gadgetVia(gadget.id),
          ...(app ? { app } : {}),
          ...(call ? { callId: call.id, turn } : {}),
          ...(queued ? { queued: true, saidAt: queued.saidAt.toISOString() } : {}),
        },
      });
      deps.wakeWorkers?.();
      if (signal?.aborted) return;
      if (agentId) s.held.set(agentId, true);
      if (s.turn) s.turn.acceptedAt = performance.now();
      send(ws, { type: "sent", agentId, ...(queued ? { id: queued.id } : {}) });
    } catch (error) {
      if (signal?.aborted) return;
      s.turn = null;
      log.warn("gadget voice clip refused", { error: String(error) });
      if (call) return endCall(ws, s, "server", "Não recebi a fala · confira a voz no app e ligue de novo");
      const code = (error as { code?: unknown }).code;
      // Past the day's voice limit a kept speech waits on the Charm and goes again later; nothing else would pass.
      if (queued) return refuseKept(typeof code === "string" ? code : "", code === "voice.limit");
      send(ws, { type: "error", code: "voice_refused", message: String((error as Error).message ?? error) });
    }
  };

  /**
   * A note from one of the Charm's apps (`{type:"note", agentId, app, text}`: the stopwatch's "Anotar na conversa"),
   * posted as the person's message from this Charm in their DM with the agent, which answers it as it answers what they
   * say there. `sent` when it is in; otherwise `failed` on that agent's screen, with what happened and what to do in
   * full (the screen a caption can't hold), and `error` for an agent the Charm's list no longer has.
   */
  const note = async (ws: GadgetSocket, s: GadgetSession, frame: Record<string, unknown>) => {
    const gadget = s.gadget;
    if (!gadget) return;
    const agentId = typeof frame.agentId === "string" ? frame.agentId : "";
    const app = charmAppOf(frame.app);
    const text = typeof frame.text === "string" ? frame.text.trim() : "";
    const refuse = (code: string, text: string) =>
      send(ws, { type: "failed", agentId, title: NOTE_FAILED, text, code });
    if (!s.peers.has(agentId))
      return send(ws, { type: "error", code: "note_agent", agentId, message: "Agente fora da lista deste Charm" });
    if (!app) return refuse("note_app", "A anotação veio sem o nome do app. Atualize o Charm.");
    if (!text) return refuse("note_empty", "Anotação vazia: nada foi enviado.");
    if (text.length > CHARM_NOTE_MAX)
      return refuse("note_long", `Anotação longa demais (mais de ${CHARM_NOTE_MAX} letras). Fale em vez de anotar.`);
    // A plan that answers only its owner: nothing would answer, so say why now, as for speech.
    const kept = await aiOf(gadget, agentId);
    if (kept && "keptOut" in kept) {
      send(ws, { type: "failed", agentId, title: "Não te atende", text: kept.full });
      return;
    }
    try {
      const { channelId } = await postCharmNote({ db, pubsub, ...deps.kinds?.().reply }, gadget, {
        agentId,
        app,
        text,
        via: gadgetVia(gadget.id),
      });
      follow(ws, s, agentId, channelId);
      s.held.set(agentId, true);
      send(ws, { type: "sent", agentId });
    } catch (error) {
      const status = domainStatus(error);
      log.warn("gadget note refused", { status, error: String(error) });
      refuse(
        "note_refused",
        status === 403
          ? "Você não pode falar com este agente agora. Veja no app quem fala com ele."
          : status === 404
            ? "A conversa com este agente não existe mais. Escolha outro agente."
            : "Não deu para anotar agora. Tente de novo em instantes ou fale o tempo.",
      );
    }
  };

  /**
   * The agents' screens (ADR 0321): shown from the person's topic, and what the person did on one goes to its agent as
   * their note from this Charm, as an app's note goes.
   */
  const views = createGadgetViews<GadgetSocket, GadgetSession>({
    db,
    pubsub,
    log,
    send,
    note: async (ws, s, agentId, text) => {
      const gadget = s.gadget;
      if (!gadget) return;
      try {
        const reply = deps.kinds?.().reply;
        const via = gadgetVia(gadget.id);
        const { channelId } = await postCharmNote({ db, pubsub, ...reply }, gadget, {
          agentId,
          app: CHARM_VIEWS_APP,
          text,
          via,
        });
        follow(ws, s, agentId, channelId);
        s.held.set(agentId, true);
        send(ws, { type: "sent", agentId });
      } catch (error) {
        const status = domainStatus(error);
        log.warn("gadget view note refused", { status, error: String(error) });
        send(ws, {
          type: "failed",
          agentId,
          title: VIEW_NOTE_FAILED,
          text:
            status === 403
              ? "O que você marcou ficou no Charm, mas você não pode falar com este agente agora. Veja no app quem fala com ele."
              : "O que você marcou ficou no Charm, mas não chegou ao agente agora. Fale com ele para contar.",
          code: "view_note",
        });
      }
    },
  });

  return {
    path: GADGET_CONNECT_PATH,

    upgrade(req: Request, server: Bun.Server<GadgetSocketData>): Response | undefined {
      if (req.headers.get("origin")) return new Response("Browsers can't connect here", { status: 403 });
      const data: GadgetSocketData = { kind: "gadget", session: null };
      return server.upgrade(req, { data }) ? undefined : new Response("WebSocket upgrade failed", { status: 400 });
    },

    open(ws: GadgetSocket) {
      ws.data.session = {
        calls: false,
        gadget: null,
        agentId: null,
        channelId: null,
        talk: null,
        talkBytes: 0,
        talkDecoder: null,
        talkWire: 0,
        subs: [],
        channels: new Map(),
        peers: new Set(),
        lines: new Map(),
        speaking: Promise.resolve(),
        turn: null,
        warmedAt: Number.NEGATIVE_INFINITY,
        speak: true,
        stream: false,
        opus: false,
        held: new Map(),
        busy: new Set(),
        decisions: new Map(),
        reacted: new Set(),
        decides: false,
        decisions2: false,
        steps: false,
        reminders: false,
        views: false,
        talkApp: null,
        capture: { shortcuts: false, queue: false, rec: false },
        talkCapture: null,
        shot: null,
      };
    },

    async message(ws: GadgetSocket, raw: string | Buffer) {
      const s = ws.data.session;
      if (!s) return;
      if (typeof raw !== "string") {
        if (s.shot) return screenPart(s, new Uint8Array(raw));
        // Audio while talking.
        if (!s.talk) return;
        s.talkWire += raw.byteLength;
        let pcm: Uint8Array = new Uint8Array(raw);
        if (s.talkDecoder) {
          try {
            const out = s.talkDecoder.decode(pcm);
            pcm = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
          } catch {
            return; // a packet it cannot read: that bit of speech is lost, not the rest
          }
        }
        if (s.talkBytes + pcm.byteLength > MAX_TALK_BYTES) return;
        s.talk.push(pcm);
        s.talkBytes += pcm.byteLength;
        return;
      }
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(raw);
      } catch {
        return;
      }
      if (frame.type === "hello") return s.gadget ? undefined : hello(ws, s, frame);
      if (!s.gadget) return ws.close(4401, "hello first");
      switch (frame.type) {
        case "call.start": {
          if (s.call || s.dialing) return;
          const agentId = typeof frame.agentId === "string" ? frame.agentId : "";
          const refuse = (text: string) => send(ws, { type: "call.end", agentId, by: "server", text });
          if (!s.calls || !agentId || s.talk) return refuse("Ligação indisponível · reconecte o Charm");
          if (!s.speak || !deps.voice() || !deps.voiceOut()) return refuse("Ative a voz no Charm e no servidor");
          const dialing = crypto.randomUUID();
          s.dialing = dialing;
          try {
            const { channelId } = await gadgetChannel(db, s.gadget, agentId);
            const blocked = await aiOf(s.gadget, agentId);
            if (s.dialing !== dialing) return;
            if (blocked) return refuse(`${blocked.short} · confira a IA no app`);
            follow(ws, s, agentId, channelId);
            s.agentId = agentId;
            s.channelId = channelId;
            s.call = new GadgetCall(agentId, log);
            send(ws, { type: "call.ready", agentId });
            warmUp(s);
          } catch {
            if (s.dialing === dialing) refuse("Não consegui ligar · confira o agente no app");
          } finally {
            if (s.dialing === dialing) s.dialing = undefined;
          }
          return;
        }
        case "call.end":
          return endCall(ws, s, "person");
        case "talk.interrupt":
          s.call?.interrupt();
          return;
        case "ping":
          return send(ws, { type: "pong" });
        case "select":
          if (typeof frame.agentId === "string") await select(ws, s, frame.agentId);
          return;
        case "talk.begin":
          return warmUp(s);
        case "talk.start": {
          if (s.dialing || (frame.call === true) !== !!s.call) return;
          s.call?.hearing();
          warmUp(s);
          s.talk = [];
          s.talkBytes = 0;
          s.talkWire = 0;
          s.talkDecoder?.close();
          s.talkDecoder = null;
          // Packets can follow talk.start immediately, without waiting for an async decoder lookup.
          const opus = frame.format === "opus" ? s.inputOpus : null;
          if (frame.format === "opus" && !opus) {
            s.talk = null;
            if (s.call) return endCall(ws, s, "server", "Áudio incompatível · reconecte o Charm");
            send(ws, { type: "error", code: "voice_format", message: "This server can't read Opus speech." });
            return;
          }
          s.talkDecoder = opus?.decoder(RATE) ?? null;
          s.talkApp = s.call ? null : charmAppOf(frame.app);
          // Kept on the Charm while it was offline, or a recording's segment (ADR 0320); a malformed segment is
          // heard as nothing at all.
          const capture = s.call ? null : captureTalkOf(frame, s.capture, new Date());
          if (capture === "invalid") {
            s.talk = null;
            log.warn("gadget segment refused", { gadgetId: s.gadget.id });
            return;
          }
          s.talkCapture = capture;
          return;
        }
        case "talk.cancel":
          s.call?.quiet(performance.now(), false);
          s.call?.noise("noise", (s.talkBytes / 2 / RATE) * 1000);
          s.talk = null;
          s.talkApp = null;
          s.talkCapture = null;
          s.talkDecoder?.close();
          s.talkDecoder = null;
          return;
        case "talk.end":
          return talkEnd(ws, s);
        case "prefs":
          if (typeof frame.speak === "boolean") s.speak = frame.speak;
          return avisos.prefs(ws, frame);
        case "notice.seen":
          return avisos.noticeSeen(ws, frame);
        case "event":
          return avisos.event(ws, frame);
        case "screen": {
          if (typeof frame.error === "string") {
            noteGadgetScreen(s.gadget.id, new Error(`gadget: ${frame.error.slice(0, 40)}`));
            return;
          }
          const w = Number(frame.w);
          const h = Number(frame.h);
          const bytes = Number(frame.bytes);
          if (frame.format !== "rgb565be" || !(w > 0 && w <= 1024 && h > 0 && h <= 1024) || bytes !== w * h * 2) return;
          s.shot = { w, h, bytes, asleep: frame.asleep === true, parts: [], got: 0 };
          return;
        }
        case "update.status": {
          const state = frame.state;
          if (state !== "installing" && state !== "busy" && state !== "failed") return;
          const text = typeof frame.text === "string" ? frame.text.slice(0, 160) : "";
          const version = state === "installing" ? text : "";
          noteGadgetUpdate(s.gadget.id, { state, version: version || "", text: state === "installing" ? "" : text });
          log.info("gadget update", { gadgetId: s.gadget.id, firmware: s.gadget.firmware, state, text });
          return;
        }
        case "find.status": {
          // Sounding (it began), or stopped: by a touch, a button, its time limit or the app's own stop.
          if (frame.state !== "ringing" && frame.state !== "stopped") return;
          noteGadgetFind(s.gadget.id, frame.state);
          log.info("gadget find", {
            gadgetId: s.gadget.id,
            state: frame.state,
            by: String(frame.by ?? "").slice(0, 20),
          });
          return;
        }
        case "note":
          return note(ws, s, frame);
        case "reminder.answer":
          return reminderAnswer(ws, s, frame);
        case "rec.start":
        case "rec.pause":
        case "rec.resume":
        case "rec.stop":
          // The conversation recorder (ADR 0320), for a firmware that announced it.
          if (s.capture.rec) await recorder.control((f) => send(ws, f), s.gadget, frame);
          return;
        case "view.done":
          return views.done(ws, s, frame);
        case "decide":
          if (typeof frame.id === "string") {
            const answer = answerOf(frame);
            if (answer) await decide(ws, s, frame.id, answer);
          }
          return;
        case "last":
          if (typeof frame.agentId === "string" && s.gadget) {
            await lastExchange(ws, s.gadget, frame.agentId).catch(() =>
              send(ws, { type: "last", agentId: frame.agentId, heard: "", reply: "", at: null }),
            );
          }
          return;
        case "stats": {
          // Numbers only, for reading how the gadget spends its battery.
          const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
          const keys = [
            "mv",
            "pct",
            "chg",
            "usb",
            "rssi",
            "cpu",
            "fps",
            "frameMs",
            "screen",
            "awakeS",
            "upS",
            "heap",
            "wDrops",
            "wReason",
            "wsDrops",
            "dozeS",
            "sentFps",
            "frameUs",
            // Memory (0.17.10): the least internal RAM free since boot, its largest block, PSRAM free (KB), and the
            // least stack each task had left (bytes; -1 when it isn't running).
            "heapMin",
            "heapBig",
            "psram",
            "stMain",
            "stUpd",
            "stPlay",
            "stWifi",
            "stTalk",
            "stWs",
            "stShot",
            // More tasks' least stack left (bytes): buttons, lwIP, system events, esp_timer.
            "stBtn",
            "stNet",
            "stEvt",
            "stTmr",
            // The last turn as the Charm lived it, in ms since the person let go of the button (-1: not yet): the
            // upload done, its words back, the reply's text, the first sound out of the speaker.
            "tSent",
            "tHeard",
            "tText",
            "tPlay",
          ];
          const stats = Object.fromEntries(keys.map((k) => [k, n(frame[k])]));
          // Its minute numbers also say it is still here (the app's Devices shows it online).
          await touchGadget(db, s.gadget.id, {}).catch(() => undefined);
          log.info("gadget stats", { gadgetId: s.gadget.id, firmware: s.gadget.firmware, ...stats });
          return;
        }
      }
    },

    close(ws: GadgetSocket) {
      const s = ws.data.session;
      if (!s) return;
      const stopped = endCall(ws, s, "drop");
      for (const c of s.channels.values()) c.unsub();
      for (const unsub of s.subs) unsub();
      s.talkDecoder?.close();
      ws.data.session = null;
      return stopped;
    },
  };
}

export type GadgetSockets = ReturnType<typeof createGadgetSockets>;
