/**
 * What a Charm captures (ADR 0320): its shortcuts, speech it kept while offline, and the conversation recorder. The
 * frames are the gadget socket's (`gadgets.ts` hands them here); each goes only to a firmware that announced its
 * feature, and only a server that can hear speech announces the two that carry it.
 *
 * Gadget → server: `talk.start` with `queued:true, at, id` (said offline, sent now) or with `rec, seq, at, ms` (a
 * recording's segment) · `{type:"rec.start", id, at, agentId?}` · `{type:"rec.pause", id}` · `{type:"rec.resume", id}` ·
 * `{type:"rec.stop", id, segments}`.
 * Server → gadget: `ready.shortcuts` · `{type:"sent", agentId, id}` (a queued speech is stored: the Charm deletes it) ·
 * `{type:"error", code:"voice_refused", message, id, retry}` · `{type:"sent", rec, seq}` (a segment is stored) ·
 * `{type:"rec.state", id, state:"live"|"paused"|"ended"|"refused", why?}` · `{type:"rec.done", id, title, summary}`.
 */

import { type PubSub, wavOfPcm16 } from "@agenteschat/adapters";
import type { Database } from "@agenteschat/db";
import {
  acceptCharmSegment,
  type CharmShortcut,
  charmShortcutOf,
  charmShortcutsFrame,
  type GadgetRow,
  gadgetChannel,
  gadgetPeers,
  markCharmRecapTold,
  setCharmRecordingPaused,
  startCharmRecording,
  stopCharmRecording,
  untoldCharmRecaps,
  type VoiceDeps,
} from "@agenteschat/engine";

/** The features of this file, as the firmware announces them in `hello.features` and the server in `ready.features`. */
export const CAPTURE_FEATURE_SHORTCUTS = "shortcuts";
export const CAPTURE_FEATURE_QUEUE = "queue";
export const CAPTURE_FEATURE_REC = "rec";

/** What both sides take of this file, for one connection. */
export interface CaptureFlags {
  shortcuts: boolean;
  queue: boolean;
  rec: boolean;
}

/** The firmware's features met by this server's: speech kept or recorded needs a server that hears speech. */
export function captureFlagsOf(features: readonly string[], hearsSpeech: boolean): CaptureFlags {
  return {
    shortcuts: features.includes(CAPTURE_FEATURE_SHORTCUTS),
    queue: hearsSpeech && features.includes(CAPTURE_FEATURE_QUEUE),
    rec: hearsSpeech && features.includes(CAPTURE_FEATURE_REC),
  };
}

/** What `ready.features` adds for these flags. */
export function captureFeatures(flags: CaptureFlags): string[] {
  return [
    ...(flags.shortcuts ? [CAPTURE_FEATURE_SHORTCUTS] : []),
    ...(flags.queue ? [CAPTURE_FEATURE_QUEUE] : []),
    ...(flags.rec ? [CAPTURE_FEATURE_REC] : []),
  ];
}

/** What `ready` adds for these flags: the shortcuts, to a firmware that lists them. */
export function captureReady(flags: CaptureFlags): { shortcuts?: CharmShortcut[] } {
  return flags.shortcuts ? { shortcuts: charmShortcutsFrame() } : {};
}

/** An id born on the Charm (a queued speech's): letters, digits and dashes. */
const DEVICE_ID = /^[A-Za-z0-9-]{8,40}$/;
/** A recording's id, longer: it names the recording for good (`charm_recordings.key`). */
const RECORDING_ID = /^[A-Za-z0-9-]{16,40}$/;
/** Segments past this many name no recording: two hours of 30-second segments with room to spare. */
export const MAX_SEGMENT_SEQ = 2000;
/** A Charm's clock this far ahead of ours is wrong: the arrival stands for it. */
const CLOCK_AHEAD_MS = 5 * 60_000;

/** When something was said by the Charm's clock (a frame's `at`, in seconds), or null when it had no good one. */
export function deviceTimeOf(at: unknown, now: Date): Date | null {
  const ms = typeof at === "number" && Number.isFinite(at) ? Math.round(at * 1000) : 0;
  // Before 2025 the Charm's clock had not been set (it starts at 1970 when the power comes back); ahead of now it is
  // wrong.
  return ms < Date.UTC(2025, 0, 1) || ms > now.getTime() + CLOCK_AHEAD_MS ? null : new Date(ms);
}

/** What a `talk.start` of this file says beyond an ordinary one. */
export type CaptureTalk =
  | { kind: "queued"; id: string; saidAt: Date }
  | { kind: "segment"; key: string; seq: number; saidAt: Date | null; ms: number | null };

/**
 * The capture a `talk.start` names, or null for ordinary speech (and for a field the firmware's features don't cover:
 * that speech is heard as ordinary speech, as an older server would). A queued speech without its id can't be
 * acknowledged, so it is ordinary too; a segment without a good id or `seq` is no segment and is not heard at all.
 */
export function captureTalkOf(
  frame: Record<string, unknown>,
  flags: CaptureFlags,
  receivedAt: Date,
): CaptureTalk | "invalid" | null {
  if (frame.rec !== undefined && flags.rec) {
    const seq = frame.seq;
    if (typeof frame.rec !== "string" || !RECORDING_ID.test(frame.rec)) return "invalid";
    if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1 || seq > MAX_SEGMENT_SEQ) return "invalid";
    const ms = typeof frame.ms === "number" && Number.isFinite(frame.ms) && frame.ms >= 0 ? Math.round(frame.ms) : null;
    return { kind: "segment", key: frame.rec, seq, saidAt: deviceTimeOf(frame.at, receivedAt), ms };
  }
  if (frame.queued === true && flags.queue && typeof frame.id === "string" && DEVICE_ID.test(frame.id))
    return { kind: "queued", id: frame.id, saidAt: deviceTimeOf(frame.at, receivedAt) ?? receivedAt };
  return null;
}

/** A recording's id from a `rec.*` frame, or null. */
export const recordingKeyOf = (value: unknown): string | null =>
  typeof value === "string" && RECORDING_ID.test(value) ? value : null;

/** What the Charm shows when speech it kept is refused, by the refusal's code (the speech is dropped or kept). */
const KEPT_REFUSALS: Record<string, string> = {
  "voice.limit": "Limite de voz do dia: mando de novo mais tarde",
  "voice.unavailable": "Voz desligada no servidor: mando de novo depois",
  "voice.plan": "Uma fala guardada não foi: voz vem com um plano do agentes.chat",
  "voice.bad_duration": "Uma fala guardada era curta ou longa demais e não foi",
  "voice.too_large": "Uma fala guardada era longa demais e não foi",
  "agent.none": "Uma fala guardada não tinha agente para ouvir",
};

/** The line for a kept speech's refusal (`KEPT_REFUSALS`), or a general one. */
export const keptRefusal = (code: string): string =>
  KEPT_REFUSALS[code] ?? "Uma fala guardada não foi aceita pelo servidor";

/**
 * Who hears speech said in a shortcut, and where: its agent, else the person's right hand, in their DM with it (opened
 * when needed). Null for speech said in no shortcut, and for a shortcut whose agent this Charm can't talk to.
 */
export async function shortcutTarget(
  db: Database,
  gadget: GadgetRow,
  app: unknown,
): Promise<{ agentId: string; channelId: string } | null> {
  const shortcut = charmShortcutOf(app);
  if (!shortcut) return null;
  const agentId = shortcut.agentId ?? (await gadgetPeers(db, gadget)).find((p) => p.rightHand)?.agentId;
  if (!agentId) return null;
  const { channelId } = await gadgetChannel(db, gadget, agentId).catch(() => ({ channelId: null }));
  return channelId ? { agentId, channelId } : null;
}

/** What the recorder needs of the server: the database, events, and the voice engines when the server has them. */
export interface RecorderDeps {
  db: Database;
  pubsub: PubSub;
  voice: () => VoiceDeps | undefined;
  log: { warn(message: string, data?: Record<string, unknown>): void };
}

/** Sends one frame to the Charm the recorder answers. */
type Say = (frame: Record<string, unknown>) => void;

/** The recorder's side of one Charm's socket (ADR 0320): its control frames, its segments and the minutes' news. */
export function createRecorder(deps: RecorderDeps) {
  const recDeps = () => {
    const voice = deps.voice();
    return voice ? { db: deps.db, pubsub: deps.pubsub, voice } : null;
  };

  /** `rec.start`, `rec.pause`, `rec.resume`, `rec.stop`: each answered with what the recording is now. */
  const control = async (say: Say, gadget: GadgetRow, frame: Record<string, unknown>) => {
    const key = recordingKeyOf(frame.id);
    if (!key) return;
    const d = recDeps();
    if (!d) return say({ type: "rec.state", id: key, state: "refused", why: "Este servidor não transcreve fala" });
    try {
      if (frame.type === "rec.start") {
        const agentId = typeof frame.agentId === "string" ? frame.agentId : null;
        const at = deviceTimeOf(frame.at, new Date()) ?? new Date();
        const { recording, why } = await startCharmRecording(d, gadget, { key, at, agentId });
        return say(
          recording
            ? { type: "rec.state", id: key, state: recording.state }
            : { type: "rec.state", id: key, state: "refused", why },
        );
      }
      if (frame.type === "rec.pause" || frame.type === "rec.resume") {
        const recording = await setCharmRecordingPaused(d, gadget, key, frame.type === "rec.pause");
        return say({ type: "rec.state", id: key, state: recording.state });
      }
      if (frame.type === "rec.stop") {
        const n = frame.segments;
        const segments = typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_SEGMENT_SEQ ? n : null;
        await stopCharmRecording(d, gadget, { key, segments });
        return say({ type: "rec.state", id: key, state: "ended" });
      }
    } catch (error) {
      deps.log.warn("gadget recording failed", { error: String(error) });
      say({ type: "rec.state", id: key, state: "refused", why: "O servidor não guardou a gravação; tente de novo" });
    }
  };

  /** A segment's speech: stored once and acknowledged (`sent{rec, seq}`), with the reason when its words must wait. */
  const segment = async (
    say: Say,
    gadget: GadgetRow,
    talk: Extract<CaptureTalk, { kind: "segment" }>,
    pcm: Uint8Array,
  ) => {
    const d = recDeps();
    if (!d) return say({ type: "rec.state", id: talk.key, state: "refused", why: "Este servidor não transcreve fala" });
    try {
      const durationMs = Math.round((pcm.byteLength / 2 / 16_000) * 1000);
      const result = await acceptCharmSegment(d, gadget, {
        key: talk.key,
        seq: talk.seq,
        saidAt: talk.saidAt,
        offsetMs: talk.ms,
        wav: wavOfPcm16(pcm, 16_000),
        durationMs,
      });
      say({ type: "sent", rec: talk.key, seq: talk.seq });
      if (result.why)
        say({ type: "rec.state", id: talk.key, state: result.stop ? "refused" : "live", why: result.why });
    } catch (error) {
      // Not stored: no `sent`, so the Charm keeps the segment and sends it again later.
      deps.log.warn("gadget segment failed", { error: String(error) });
    }
  };

  /** The minutes this Charm hasn't heard of yet: told now, each once. */
  const tellDone = async (say: Say, gadget: GadgetRow) => {
    for (const r of await untoldCharmRecaps(deps.db, gadget.id)) {
      say({ type: "rec.done", id: r.key, title: r.title ?? "", summary: r.summary ?? "" });
      await markCharmRecapTold(deps.db, r.id);
    }
  };

  return { control, segment, tellDone };
}
