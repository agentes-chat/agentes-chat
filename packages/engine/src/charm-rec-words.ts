/**
 * Where the words of a Charm recording's segment go (ADR 0320): onto the segment, never into a message. Apart from
 * `charm-rec.ts` because the voice job (`voice.ts`) calls it, and `charm-rec.ts` makes its clips through `voice.ts`.
 */
import { and, type Database, eq, inArray, schema, sql } from "@agenteschat/db";
import { enqueue } from "./outbox";

const { charmRecordings, charmRecordingSegments, voiceClips } = schema;

/** The job that writes a recording's minutes, once it ended and its segments have their words. */
export const CHARM_REC_RECAP_JOB = "charm.rec.recap";
/** Past this long after its end, a recording's minutes go out without the segments that never came. */
export const CHARM_REC_GAP_MS = 24 * 3_600_000;

/** The recording segment a voice clip is (`via.recording`, `via.seq`), or null for any other clip. */
export function recordingSegmentOf(via: Record<string, unknown> | null): { recordingId: string; seq: number } | null {
  const recordingId = via?.recording;
  const seq = via?.seq;
  return typeof recordingId === "string" && typeof seq === "number" ? { recordingId, seq } : null;
}

/**
 * A segment's clip was heard: its words (null when no engine made any out) go onto the segment, the clip is done
 * with, and the recording's minutes are asked for when this was the last segment it waited on.
 */
export async function fileSegmentWords(
  db: Database,
  clip: { id: string; orgId: string; via: Record<string, unknown> | null },
  words: { text: string; engine: string | null; costNanoUsd: number } | null,
): Promise<void> {
  const segment = recordingSegmentOf(clip.via);
  if (!segment) return;
  const text = words?.text.trim() ?? "";
  await db
    .update(voiceClips)
    .set({
      status: text ? "sent" : "dropped",
      engine: words?.engine ?? null,
      costNanoUsd: words?.costNanoUsd ?? 0,
    })
    .where(eq(voiceClips.id, clip.id));
  await db
    .update(charmRecordingSegments)
    .set({ state: text ? "done" : "dropped", text: text || null, updatedAt: new Date() })
    .where(
      and(
        eq(charmRecordingSegments.recordingId, segment.recordingId),
        eq(charmRecordingSegments.seq, segment.seq),
        eq(charmRecordingSegments.orgId, clip.orgId),
      ),
    );
  await askMinutesWhenReady(db, segment.recordingId);
}

/**
 * Asks for a recording's minutes when they can be written: it ended, no segment waits for its words, and either every
 * segment the Charm counted is here or `CHARM_REC_GAP_MS` passed since its end. Once per recording.
 */
export async function askMinutesWhenReady(db: Database, recordingId: string, now = new Date()): Promise<boolean> {
  const [rec] = await db.select().from(charmRecordings).where(eq(charmRecordings.id, recordingId));
  if (rec?.state !== "ended" || rec.recapMessageId) return false;
  const [counts] = await db
    .select({
      here: sql<number>`count(*)::int`,
      waiting: sql<number>`count(*) filter (where ${charmRecordingSegments.state} in ('held', 'pending'))::int`,
    })
    .from(charmRecordingSegments)
    .where(eq(charmRecordingSegments.recordingId, recordingId));
  const late = now.getTime() - (rec.endedAt ?? now).getTime() >= CHARM_REC_GAP_MS;
  if (!late && (counts?.waiting ?? 0) > 0) return false;
  if (!late && rec.segments !== null && (counts?.here ?? 0) < rec.segments) return false;
  // Past the gap, what still waits will not be in the minutes: it is let go.
  if (late && (counts?.waiting ?? 0) > 0)
    await db
      .update(charmRecordingSegments)
      .set({ state: "dropped", updatedAt: now })
      .where(
        and(
          eq(charmRecordingSegments.recordingId, recordingId),
          inArray(charmRecordingSegments.state, ["held", "pending"]),
        ),
      );
  await enqueue(db, {
    orgId: rec.orgId,
    kind: CHARM_REC_RECAP_JOB,
    payload: { recordingId },
    dedupeKey: `${CHARM_REC_RECAP_JOB}:${recordingId}`,
  });
  return true;
}
