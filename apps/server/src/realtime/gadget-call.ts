import type { Logger } from "../logger";

/** After the goodbye is heard, how long the person has to speak again and keep the call (a new turn, `listen`). */
export const HANG_UP_GRACE_MS = 3000;

/** Words that turn a request around ("não desliga", "don't hang up"): a sentence with one is never a hang-up. */
const NEGATION = /\b(?:nao|nem|nunca|jamais|not|never|dont|don't|do not)\b/;

/** Courtesies before or after the request ("tchau, pode desligar", "pode encerrar, obrigado"). */
const COURTESY =
  /^(?:(?:ok|okay|beleza|certo|pronto|bom|entao|agora|ja|ta bom|tudo bem|tudo certo|obrigad[oa]|muito obrigad[oa]|valeu|tchau|tchau tchau|ate mais|ate logo|ate depois|era isso|e isso|so isso|era so isso|thanks|thank you|bye|goodbye|alright|so|now)\s*)+$/;

/** The request itself, as a whole clause: hang up, with nothing else as its object than the call. */
const HANG_UP = [
  /^(?:(?:entao|agora|ja|tchau|valeu|ok|pronto)\s+)*(?:(?:voce|vc|ce)\s+)?(?:(?:ja\s+)?(?:pode|podes)\s+(?:ja\s+)?)?(?:desligar|desliga|desligue|encerrar|encerra|encerre)(?:\s+(?:a|essa|esta|nossa)?\s*(?:ligacao|chamada))?(?:\s+(?:o\s+)?telefone)?(?:\s+(?:agora|ja|entao|por favor|ai|pfv|pf))*$/,
  /^(?:(?:entao|agora|ja|ok|pronto)\s+)*(?:(?:ja\s+)?(?:pode|podes)\s+)?(?:finalizar|finaliza|terminar|termina)\s+(?:a|essa|esta|nossa)\s+(?:ligacao|chamada)(?:\s+(?:agora|ja|por favor))*$/,
  /^(?:(?:ok|okay|alright|so|now|bye|thanks)\s+)*(?:(?:you\s+)?(?:can|may)\s+(?:go\s+ahead\s+and\s+)?)?(?:please\s+)?(?:hang\s+up|end\s+(?:the|this|our)\s+call)(?:\s+(?:now|please))*$/,
];

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const ownNames = (names: readonly string[]) => new Set(names.map((n) => plain(n).trim()).filter(Boolean));
const clausesOf = (sentence: string, own: Set<string>) =>
  sentence
    .split(/[,:\u2014-]+/)
    .map((c) =>
      c
        .replace(/[^\p{L}\p{N}' ]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((c) => c && !own.has(c));

/**
 * Whether what the person said in a call asks to hang up (ADR 0295, "Ligação"): its last sentence is the request, in
 * plain words ("pode desligar", "desliga", "tchau, pode encerrar", "you can hang up"), with courtesies around it and the
 * agent's name, never with a negation or an object that isn't the call ("desliga a luz"). The call then ends once the
 * reply to it is heard, whether the agent called `end_call` or not: what the person asks of the call is theirs.
 */
export function asksToHangUp(said: string, names: readonly string[] = []): boolean {
  const own = ownNames(names);
  const last = plain(said)
    .split(/[.!?;\n]+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
    .at(-1);
  if (!last || NEGATION.test(last)) return false;
  const clauses = clausesOf(last, own);
  while (clauses.length > 1 && COURTESY.test(clauses.at(-1) ?? "")) clauses.pop();
  const request = clauses.at(-1);
  if (!request || !HANG_UP.some((form) => form.test(request))) return false;
  return clauses.slice(0, -1).every((c) => COURTESY.test(c));
}

/**
 * Whether what the person said holds nothing to answer: no words at all, or only courtesies and the agent's name
 * ("tchau", "valeu, Clara", "obrigado, tchau"). After a goodbye such words never keep the call (ADR 0295 addendum
 * of 2026-12-13, "A segment is not a turn").
 */
export function onlyCourtesy(said: string, names: readonly string[] = []): boolean {
  const own = ownNames(names);
  return plain(said)
    .split(/[.!?;\n]+/)
    .flatMap((sentence) => clausesOf(sentence, own))
    .every((c) => COURTESY.test(c));
}

/** What the person said in a turn, as the hang-up reads it: a request, a courtesy (or nothing), or real speech. */
export type HeardKind = "request" | "courtesy" | "speech";

export function heardKind(said: string, names: readonly string[] = []): HeardKind {
  if (asksToHangUp(said, names)) return "request";
  return onlyCourtesy(said, names) ? "courtesy" : "speech";
}

/**
 * How long a hang-up waits, at most, for the words of a segment that opened after the goodbye: past it, words that
 * never came (a failed transcription, a lost socket frame) keep nothing.
 */
export const HANG_UP_HOLD_MAX_MS = 20_000;

/** Why a hang-up that waited on a segment goes on: what that segment turned out to be. */
export type ReleaseWhy = "noise" | "short" | "empty" | "courtesy" | "request" | "timeout";

/**
 * A call on the Charm (ADR 0295, "Ligação"), on the socket that holds it: its turns, what is being said, the hang-up
 * the agent or the person asked for and the call's timings. Hanging up stops nothing the person asked: a turn the
 * agent is still answering ends as any message does and its reply stays in the conversation, only no longer spoken.
 *
 * A turn is what the person said and the server sent to be heard (`sent`), never a segment that merely opened: the
 * Charm opens one on 60 ms of sound, and without echo cancelling the tail of the agent's own goodbye, a cough or the
 * room is enough (ADR 0295 addendum of 2026-12-13). A segment holds a hang-up until its words are known, and only
 * real speech keeps the call (`heard`); noise, nothing, a courtesy or another request let it go on.
 */
export class GadgetCall {
  readonly id = crypto.randomUUID();
  /** Turns sent to be heard: the number in each one's `meta.via.turn`. */
  turn = 0;
  output = new AbortController();
  /** Each turn's recording (`clientId`): a recording dropped unheard (`voice.dropped`) says which turn it was. */
  readonly clips = new Map<string, number>();
  private quietSince: number | null = performance.now();
  private longest = 0;
  private awaiting = false;
  /** A segment is open on the Charm (`hearing`) and has not ended as noise or been sent. */
  private segment = false;
  /** The turn in which the person asked to hang up (`asksToHangUp`): its reply, once heard, ends the call. */
  askedToEnd: number | null = null;
  private hangUp: {
    end: () => void;
    /** When it ends, unless a segment holds it (performance.now()). */
    deadline: number;
    by: string;
    /** The last turn sent when it was set: words of a turn up to it are older than the goodbye. */
    after: number;
    timer?: ReturnType<typeof setTimeout>;
    /** A segment opened after it was set: the call waits for its words (or its end as noise). */
    held: boolean;
    /** Turns sent since it was held whose words have not come back. */
    waiting: Set<number>;
    heldAt: number;
  } | null = null;

  constructor(
    readonly agentId: string,
    private log: Logger,
  ) {}

  /** A hang-up is set (`finish`): it waits for the reply to be heard, the grace and any segment opened since. */
  get ending() {
    return this.hangUp !== null;
  }

  private sound(now: number) {
    if (this.quietSince !== null) this.longest = Math.max(this.longest, now - this.quietSince);
    this.quietSince = null;
  }

  private arm(now = performance.now()) {
    const h = this.hangUp;
    if (!h) return;
    clearTimeout(h.timer);
    const wait = h.held ? HANG_UP_HOLD_MAX_MS - (now - h.heldAt) : h.deadline - now;
    h.timer = setTimeout(() => (h.held ? this.release("timeout") : this.endNow()), Math.max(0, wait));
  }

  private endNow() {
    const h = this.hangUp;
    if (!h) return;
    this.hangUp = null;
    clearTimeout(h.timer);
    h.end();
  }

  /** The agent stops speaking (the person's tap or voice over it): what it says is dropped; a hang-up stays set. */
  interrupt() {
    this.output.abort();
    this.awaiting = false;
    this.quietSince ??= performance.now();
    const h = this.hangUp;
    if (h && !h.held) {
      // The goodbye was cut: nothing more to hear, only the grace from now.
      h.deadline = Math.min(h.deadline, performance.now() + HANG_UP_GRACE_MS);
      this.arm();
    }
  }

  /**
   * A segment opened on the Charm (`talk.start`): what the agent is saying stops, as before. It is no turn yet, and a
   * hang-up set waits for what the segment turns out to be (`noise`, or `sent` then `heard` or `dropped`).
   */
  hearing() {
    this.output.abort();
    this.output = new AbortController();
    this.awaiting = false;
    this.segment = true;
    this.sound(performance.now());
    const h = this.hangUp;
    if (h && !h.held) {
      h.held = true;
      h.heldAt = performance.now();
      this.arm(h.heldAt);
      this.log.info("gadget call hang-up held", { callId: this.id, turn: this.turn, by: h.by });
    }
  }

  /** The segment ended with nothing to send: canceled on the Charm (`talk.cancel`) or too short to hear. */
  noise(kind: "noise" | "short", audioMs: number) {
    if (!this.segment) return;
    this.segment = false;
    this.log.info("gadget call segment dropped", {
      callId: this.id,
      turn: this.turn,
      kind,
      audio_ms: Math.round(audioMs),
      ending: this.ending,
    });
    this.settle(kind);
  }

  /** The segment was sent to be heard: it is the next turn, the number its words carry back (`meta.via.turn`). */
  sent(): number {
    this.segment = false;
    this.turn++;
    if (this.hangUp?.held) this.hangUp.waiting.add(this.turn);
    return this.turn;
  }

  /**
   * The words of turn `turn` came back (`kind` from `heardKind`). A request marks the turn whose reply ends the call;
   * real speech said after the goodbye keeps the call (the hang-up is dropped); a courtesy keeps nothing.
   */
  heard(turn: number, kind: HeardKind, chars: number) {
    const h = this.hangUp;
    this.log.info("gadget call heard", {
      callId: this.id,
      turn,
      live_turn: this.turn,
      chars,
      asks_hang_up: kind === "request",
      courtesy: kind === "courtesy",
      ending: !!h,
    });
    if (kind === "request") this.askedToEnd = turn;
    else if (kind === "speech" && (this.askedToEnd ?? 0) < turn) this.askedToEnd = null;
    if (!h || turn <= h.after) return;
    if (kind === "speech") {
      clearTimeout(h.timer);
      this.hangUp = null;
      this.log.info("gadget call hang-up canceled", { callId: this.id, turn, by: h.by, why: "speech", chars });
      return;
    }
    h.waiting.delete(turn);
    this.settle(kind === "request" ? "request" : "courtesy");
  }

  /** Nothing was heard in turn `turn` (`voice.dropped`): its words never come. */
  dropped(turn: number) {
    this.log.info("gadget call heard", { callId: this.id, turn, live_turn: this.turn, chars: 0, ending: this.ending });
    this.hangUp?.waiting.delete(turn);
    this.settle("empty");
  }

  /** A held hang-up goes on once no segment is open and every turn sent since has its words. */
  private settle(why: ReleaseWhy) {
    const h = this.hangUp;
    if (!h?.held || this.segment || h.waiting.size > 0) return;
    this.release(why);
  }

  private release(why: ReleaseWhy) {
    const h = this.hangUp;
    if (!h?.held) return;
    const now = performance.now();
    h.held = false;
    h.waiting.clear();
    this.log.info("gadget call hang-up resumed", {
      callId: this.id,
      turn: this.turn,
      by: h.by,
      why,
      held_ms: Math.round(now - h.heldAt),
      left_ms: Math.max(0, Math.round(h.deadline - now)),
    });
    this.arm(now);
  }

  quiet(now: number, awaiting: boolean) {
    this.quietSince = now;
    this.awaiting = awaiting;
  }

  reply(now: number) {
    if (this.awaiting && this.quietSince !== null)
      this.log.info("gadget call turn", {
        callId: this.id,
        turn: this.turn,
        reply_ms: Math.round(now - this.quietSince),
      });
    this.awaiting = false;
    this.sound(now);
  }

  /**
   * Hang up (`end_call`, or the person's request): `end` runs once the reply's last `playbackMs` are heard and the
   * grace is over. A segment the person opens holds it until its words are known; only real speech drops it (`heard`).
   * `turn` is the turn the reply answers, `by` who asked: both only for the log.
   */
  finish(end: () => void, playbackMs: number, why: { turn?: number | null; by?: string } = {}) {
    const old = this.hangUp;
    if (old) clearTimeout(old.timer);
    const now = performance.now();
    const by = why.by ?? "agent";
    // What is still to be heard of turns after the one this reply answers keeps holding it; the rest is answered.
    const answered = why.turn ?? this.turn;
    const waiting = new Set([...(old?.waiting ?? [])].filter((t) => t > answered));
    const held = this.segment || waiting.size > 0;
    this.hangUp = {
      end,
      deadline: now + HANG_UP_GRACE_MS + Math.max(0, playbackMs),
      by,
      after: this.turn,
      held,
      waiting,
      heldAt: held && old?.held ? old.heldAt : now,
    };
    this.log.info("gadget call hang-up set", {
      callId: this.id,
      turn: why.turn ?? null,
      live_turn: this.turn,
      by,
      playback_ms: Math.round(Math.max(0, playbackMs)),
      held: this.hangUp.held,
    });
    this.arm(now);
  }

  close(by: string) {
    const h = this.hangUp;
    if (h) clearTimeout(h.timer);
    this.hangUp = null;
    this.interrupt();
    this.sound(performance.now());
    this.log.info("gadget call ended", {
      callId: this.id,
      by,
      turns: this.turn,
      max_silence_ms: Math.round(this.longest),
      ...(h ? { hang_up_pending: h.by, hang_up_held: h.held } : {}),
    });
  }
}
