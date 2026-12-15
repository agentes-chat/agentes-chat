import type { CallMember } from "./call-store";

/** A mark before the voice slot, in the order they show. */
export type RosterMark = "hand" | "screen" | "camera" | "silenced";
/** What the voice slot at a roster row's end says: a person's microphone off, an agent stopped or out of voice time. */
export type RosterVoiceMark = "micOff" | "quiet" | "capped";

/**
 * Someone in a call as a roster row reads them: the room's member while this device is in the call, else only what the
 * server says (an agent's voice). `hand` and `quiet` come from the room when it carries them.
 */
export type RosterSubject = Pick<CallMember, "kind" | "voice"> &
  Partial<Pick<CallMember, "micOn" | "cameraOn" | "screenOn">> & { hand?: number | null; quiet?: boolean };

/**
 * The small marks on a call roster's row (the sidebar under a voice channel), like Discord's: a raised hand, sharing
 * the screen, the camera on, muted for me, then the voice slot. The voice slot is its own field so a row can keep its
 * room while it is empty: a microphone going on and off never moves the row's words.
 */
export function rosterMarks(
  who: RosterSubject,
  silenced = false,
): { marks: RosterMark[]; voice: RosterVoiceMark | null } {
  const marks: RosterMark[] = [];
  if (who.hand != null) marks.push("hand");
  if (who.screenOn) marks.push("screen");
  if (who.cameraOn) marks.push("camera");
  if (silenced) marks.push("silenced");
  const voice =
    who.kind === "agent"
      ? who.voice === "capped"
        ? "capped"
        : who.quiet
          ? "quiet"
          : null
      : who.micOn === false
        ? "micOff"
        : null;
  return { marks, voice };
}
