/**
 * The Charm's conversation recorder (ADR 0320). The Charm records a conversation in segments of at most 30 s and sends
 * each one, live or later from what it kept offline, in any order and maybe twice. Each segment becomes a voice clip
 * (ADR 0100: the same engines, the same daily limits, the same retention) that posts no message: its words go onto the
 * segment (`charm-rec-words.ts`). Past the day's voice limit a segment's audio is held here and made a clip when the
 * limit allows. Once the recording ended and its segments have their words, its minutes are written
 * (`charm-rec-minutes.ts`).
 */
import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, eq, inArray, lte, schema, sql } from "@agenteschat/db";
import { askMinutesWhenReady } from "./charm-rec-words";
import { type GadgetRow, gadgetChannel, gadgetPeers } from "./gadgets";
import { enqueue } from "./outbox";
import { acceptVoiceClip, type VoiceDeps, voiceNeedsPlan, voiceOn } from "./voice";

const { charmRecordings, charmRecordingSegments } = schema;

/** The recorder's sweep (`sweepCharmRecordings`), queued every few minutes by the workers. */
export const CHARM_REC_SWEEP_JOB = "charm.rec.sweep";
/** The job that makes clips of the segments held over the voice limit, when the limit allows. */
export const CHARM_REC_RELEASE_JOB = "charm.rec.release";
/** How long held segments wait before the limit is tried again. */
const RELEASE_AFTER_MS = 20 * 60_000;
/** A recording nothing came from for this long ended without its `rec.stop` (the Charm lost power, say). */
export const CHARM_REC_IDLE_MS = 6 * 3_600_000;
/** The longest recording kept: past it, its segments are refused. */
export const CHARM_REC_MAX_MS = 2 * 3_600_000;

export type CharmRecording = typeof charmRecordings.$inferSelect;

export interface CharmRecDeps {
  db: Database;
  pubsub?: PubSub;
  voice: VoiceDeps;
}

/** Why a recording or a segment can't be taken, in the Charm's words; null when it can. */
export type CharmRecRefusal = string | null;

/** The line a voice refusal shows on the Charm, by its code, and whether the recording can go on at all. */
function refusalOf(code: unknown): { why: string; stops: boolean } {
  switch (code) {
    case "voice.unavailable":
      return { why: "Voz desligada neste espaço: a gravação não pode ser transcrita", stops: true };
    case "voice.plan":
      return { why: "Gravar conversas vem com um plano do agentes.chat", stops: true };
    case "voice.bad_duration":
    case "voice.too_large":
      return { why: "Um trecho veio com tamanho errado e ficou de fora", stops: false };
    default:
      return { why: "O servidor recusou um trecho da gravação", stops: false };
  }
}

/** The recording a Charm names by its key, made on the first frame that names it (frames come in any order). */
async function recordingOf(
  db: Database,
  gadget: GadgetRow,
  key: string,
  start: { at: Date; agentId?: string | null },
): Promise<CharmRecording> {
  const [found] = await db
    .select()
    .from(charmRecordings)
    .where(and(eq(charmRecordings.gadgetId, gadget.id), eq(charmRecordings.key, key)));
  if (found) return found;
  const peers = await gadgetPeers(db, gadget);
  // Its agent, when the Charm named one it may talk to; else the person's right hand.
  const agentId =
    peers.find((p) => p.agentId === start.agentId)?.agentId ??
    peers.find((p) => p.rightHand)?.agentId ??
    peers[0]?.agentId;
  if (!agentId) throw new Error("no agent for this Charm");
  const { channelId } = await gadgetChannel(db, gadget, agentId);
  await db
    .insert(charmRecordings)
    .values({
      orgId: gadget.orgId,
      userId: gadget.userId,
      gadgetId: gadget.id,
      agentId,
      channelId,
      key,
      startedAt: start.at,
    })
    .onConflictDoNothing();
  const [row] = await db
    .select()
    .from(charmRecordings)
    .where(and(eq(charmRecordings.gadgetId, gadget.id), eq(charmRecordings.key, key)));
  if (!row) throw new Error("recording not kept");
  return row;
}

/**
 * `rec.start`: the recording is live (or was already, for a start sent again). Refused only where speech can't be
 * heard at all, with the reason.
 */
export async function startCharmRecording(
  deps: CharmRecDeps,
  gadget: GadgetRow,
  input: { key: string; at: Date; agentId?: string | null },
): Promise<{ recording: CharmRecording | null; why: CharmRecRefusal }> {
  if (!(await voiceOn(deps.voice, gadget.orgId))) return { recording: null, why: refusalOf("voice.unavailable").why };
  if (await voiceNeedsPlan(deps.db, gadget.orgId)) return { recording: null, why: refusalOf("voice.plan").why };
  const recording = await recordingOf(deps.db, gadget, input.key, input);
  await touch(deps.db, recording.id, {});
  return { recording, why: null };
}

/** `rec.pause` and `rec.resume`: only what the recording is now; nothing is said meanwhile. */
export async function setCharmRecordingPaused(deps: CharmRecDeps, gadget: GadgetRow, key: string, paused: boolean) {
  const recording = await recordingOf(deps.db, gadget, key, { at: new Date() });
  if (recording.state === "ended") return recording;
  await touch(deps.db, recording.id, { state: paused ? "paused" : "live" });
  return { ...recording, state: paused ? ("paused" as const) : ("live" as const) };
}

/**
 * `rec.stop`: the recording ended, with `segments` recorded on the Charm. Its minutes are asked for at once when
 * every one of them already has its words; else when the last does.
 */
export async function stopCharmRecording(
  deps: CharmRecDeps,
  gadget: GadgetRow,
  input: { key: string; segments: number | null; at?: Date },
): Promise<CharmRecording> {
  const recording = await recordingOf(deps.db, gadget, input.key, { at: input.at ?? new Date() });
  if (recording.state !== "ended") {
    await deps.db
      .update(charmRecordings)
      .set({ state: "ended", endedAt: new Date(), segments: input.segments, lastActivityAt: new Date() })
      .where(eq(charmRecordings.id, recording.id));
  }
  await askMinutesWhenReady(deps.db, recording.id);
  const [row] = await deps.db.select().from(charmRecordings).where(eq(charmRecordings.id, recording.id));
  return row ?? recording;
}

/** A segment as it arrives: its audio already a WAV, when it was said and where in the recording. */
export interface CharmSegmentInput {
  key: string;
  seq: number;
  saidAt: Date | null;
  offsetMs: number | null;
  wav: Uint8Array;
  durationMs: number;
}

/**
 * One segment of a recording. Stored once: sent again (a lost `sent`), it is acknowledged and nothing else. Over the
 * day's voice limit its audio is held and `why` says the words will wait; a refusal that ends the recording says so
 * with `stop`.
 */
export async function acceptCharmSegment(
  deps: CharmRecDeps,
  gadget: GadgetRow,
  input: CharmSegmentInput,
): Promise<{ stored: boolean; why: CharmRecRefusal; stop: boolean }> {
  const { db } = deps;
  const recording = await recordingOf(db, gadget, input.key, { at: input.saidAt ?? new Date() });
  // Its minutes already went out: a segment this late can't change them, and the Charm lets it go.
  if (recording.recapMessageId) return { stored: true, why: null, stop: false };
  const offset = input.offsetMs ?? 0;
  if (offset > CHARM_REC_MAX_MS)
    return { stored: true, why: "A gravação passou de 2 horas: o resto ficou de fora", stop: true };
  const inserted = await db
    .insert(charmRecordingSegments)
    .values({
      recordingId: recording.id,
      orgId: recording.orgId,
      seq: input.seq,
      saidAt: input.saidAt,
      offsetMs: input.offsetMs,
      durationMs: input.durationMs,
      state: "pending",
    })
    .onConflictDoNothing()
    .returning({ seq: charmRecordingSegments.seq });
  await touch(db, recording.id, {});
  if (inserted.length === 0) return { stored: true, why: null, stop: false };
  try {
    const { clipId } = await clipOf(deps, recording, input.seq, input.wav, input.durationMs);
    await setSegment(db, recording.id, input.seq, { clipId });
    return { stored: true, why: null, stop: false };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "voice.limit") {
      await hold(deps, recording, input.seq, input.wav);
      return { stored: true, why: "Limite de voz do dia: a transcrição espera, o áudio está guardado", stop: false };
    }
    await setSegment(db, recording.id, input.seq, { state: "dropped" });
    await askMinutesWhenReady(db, recording.id);
    const refusal = refusalOf(code);
    return { stored: true, why: refusal.why, stop: refusal.stops };
  }
}

/** The clip a segment's audio becomes: one per segment, whoever sends it how many times. */
const clipOf = (deps: CharmRecDeps, recording: CharmRecording, seq: number, wav: Uint8Array, durationMs: number) =>
  acceptVoiceClip(deps.voice, recording.userId, recording.orgId, recording.channelId, {
    audio: wav,
    contentType: "audio/wav",
    durationMs,
    peaks: [],
    clientId: `charm-rec:${recording.id}:${seq}`,
    via: { kind: "charm-recording", gadgetId: recording.gadgetId, recording: recording.id, seq },
  });

/** Over the limit: the audio waits in the workspace's storage, and a job tries again later. */
async function hold(deps: CharmRecDeps, recording: CharmRecording, seq: number, wav: Uint8Array) {
  const place = await deps.voice.blobs.forOrg(recording.orgId);
  const key = `${place.prefix}charm-rec/${recording.id}/${seq}`;
  await place.store.put(key, wav, { contentType: "audio/wav" });
  await setSegment(deps.db, recording.id, seq, {
    state: "held",
    heldBlobKey: key,
    storageConfigId: place.storageConfigId,
  });
  await releaseLater(deps.db, recording);
}

async function releaseLater(db: Database, recording: CharmRecording) {
  const runAt = new Date(Date.now() + RELEASE_AFTER_MS);
  await enqueue(db, {
    orgId: recording.orgId,
    kind: CHARM_REC_RELEASE_JOB,
    payload: { recordingId: recording.id },
    runAt,
    // One try per window: a dedupe key is never used twice.
    dedupeKey: `${CHARM_REC_RELEASE_JOB}:${recording.id}:${Math.floor(runAt.getTime() / RELEASE_AFTER_MS)}`,
  });
}

/**
 * The `charm.rec.release` job: the held segments of a recording, in order, become clips while the voice limit
 * allows; at the limit again, the rest waits for the next try.
 */
export async function releaseHeldSegments(deps: CharmRecDeps, recordingId: string): Promise<number> {
  const { db } = deps;
  const [recording] = await db.select().from(charmRecordings).where(eq(charmRecordings.id, recordingId));
  if (!recording) return 0;
  const held = await db
    .select()
    .from(charmRecordingSegments)
    .where(and(eq(charmRecordingSegments.recordingId, recordingId), eq(charmRecordingSegments.state, "held")))
    .orderBy(asc(charmRecordingSegments.seq));
  let made = 0;
  for (const segment of held) {
    if (!segment.heldBlobKey) continue;
    const store = await deps.voice.blobs.forConfig(recording.orgId, segment.storageConfigId);
    const stored = await store.get(segment.heldBlobKey);
    try {
      if (!stored) throw Object.assign(new Error("held audio gone"), { code: "gone" });
      const { clipId } = await clipOf(deps, recording, segment.seq, stored.body, segment.durationMs);
      await setSegment(db, recordingId, segment.seq, { state: "pending", clipId, heldBlobKey: null });
      made++;
    } catch (error) {
      if ((error as { code?: unknown }).code === "voice.limit") {
        await releaseLater(db, recording);
        return made;
      }
      await setSegment(db, recordingId, segment.seq, { state: "dropped", heldBlobKey: null });
    }
    await store.delete(segment.heldBlobKey).catch(() => undefined);
  }
  await askMinutesWhenReady(db, recordingId);
  return made;
}

/**
 * The recorder's sweep: a recording nothing came from in `CHARM_REC_IDLE_MS` ends as if stopped, and an ended one whose
 * missing segments never came gets its minutes past the gap (`askMinutesWhenReady`).
 */
export async function sweepCharmRecordings(db: Database, now = new Date()): Promise<number> {
  const idle = await db
    .update(charmRecordings)
    .set({ state: "ended", endedAt: sql`${charmRecordings.lastActivityAt}` })
    .where(
      and(
        inArray(charmRecordings.state, ["live", "paused"]),
        lte(charmRecordings.lastActivityAt, new Date(now.getTime() - CHARM_REC_IDLE_MS)),
      ),
    )
    .returning({ id: charmRecordings.id });
  const waiting = await db
    .select({ id: charmRecordings.id })
    .from(charmRecordings)
    .where(and(eq(charmRecordings.state, "ended"), sql`${charmRecordings.recapMessageId} is null`))
    .limit(200);
  let asked = 0;
  for (const r of [...idle, ...waiting]) if (await askMinutesWhenReady(db, r.id, now)) asked++;
  return asked;
}

const touch = (db: Database, id: string, set: Partial<CharmRecording>) =>
  db
    .update(charmRecordings)
    .set({ ...set, lastActivityAt: new Date() })
    .where(eq(charmRecordings.id, id));

const setSegment = (
  db: Database,
  recordingId: string,
  seq: number,
  set: Partial<typeof charmRecordingSegments.$inferInsert>,
) =>
  db
    .update(charmRecordingSegments)
    .set({ ...set, updatedAt: new Date() })
    .where(and(eq(charmRecordingSegments.recordingId, recordingId), eq(charmRecordingSegments.seq, seq)));
