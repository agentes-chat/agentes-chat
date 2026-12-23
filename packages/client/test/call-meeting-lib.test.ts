import { expect, test } from "bun:test";
import { callMeetingUpdateOf } from "../src/calls/events";
import { callMeetingOf, callRecapOf } from "../src/lib/call-card";

const card = {
  v: 1 as const,
  meetingId: "m1",
  callId: "c1",
  agentId: "a1",
  byUserId: "u1",
  platform: "meet" as const,
  state: "ended" as const,
  reason: "not_admitted" as const,
  shown: null,
  asks: [{ id: "q1", text: "How many red chairs are left?", at: "2026-12-22T15:05:00.000Z" }],
  startedAt: "2026-12-22T15:00:00.000Z",
  stateAt: "2026-12-22T15:10:00.000Z",
  joinedAt: null,
  endedAt: "2026-12-22T15:10:00.000Z",
  againUntil: "2026-12-22T16:10:00.000Z",
};

test("a meeting's card is read whole; one from a newer server keeps what this build knows, a broken one is none", () => {
  expect(callMeetingOf({ callMeeting: card })).toEqual(card);
  const shown = { kind: "screen", id: "a2" };
  expect(callMeetingOf({ callMeeting: { ...card, state: "in", reason: null, shown } })?.shown).toEqual({
    kind: "screen",
    id: "a2",
  });
  expect(
    callMeetingOf({ callMeeting: { ...card, reason: "a_new_reason", shown: { kind: "video", id: "x" } } }),
  ).toEqual({ ...card, reason: null });
  const { asks: _, ...older } = card;
  expect(callMeetingOf({ callMeeting: older })?.asks).toEqual([]);
  expect(callMeetingOf({ callMeeting: { ...card, asks: [...card.asks, { id: 3 }, null] } })?.asks).toEqual(card.asks);
  for (const broken of [{ state: "dancing" }, { platform: "zoom" }, { meetingId: 3 }]) {
    expect(callMeetingOf({ callMeeting: { ...card, ...broken } })).toBeNull();
  }
  expect(callMeetingOf({})).toBeNull();
});

test("call_meeting.updated puts the card where its message is; anything else is not one", () => {
  const event = { type: "call_meeting.updated", channelId: "ch1", messageId: "msg1", meeting: card };
  expect(callMeetingUpdateOf(event)).toEqual({ channelId: "ch1", messageId: "msg1", meeting: card });
  expect(callMeetingUpdateOf({ ...event, type: "call_recording.updated" })).toBeNull();
  expect(callMeetingUpdateOf({ type: "call_meeting.updated" })).toBeNull();
});

test("a recap says it is of an outside meeting", () => {
  const recap = { callId: "c1", startedAt: card.startedAt, endedAt: card.endedAt };
  expect(callRecapOf({ callRecap: { ...recap, outside: true } })?.outside).toBe(true);
  expect(callRecapOf({ callRecap: recap })?.outside).toBeUndefined();
});
