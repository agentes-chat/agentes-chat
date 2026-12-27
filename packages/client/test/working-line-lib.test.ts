import { afterEach, expect, test } from "bun:test";
import type { Message } from "../src/api/types";
import { barEntries, turnAtWork } from "../src/lib/activity";
import { runsOnLine } from "../src/lib/working-line";
import { steerStore } from "../src/realtime/steer";
import type { LiveRun } from "../src/realtime/streams";

/**
 * The working line stands under the newest message: work that began before that message must not read as the answer
 * to it.
 */

afterEach(() => steerStore.reset());

const MIN = 60_000;
const NOW = Date.parse("2026-11-10T12:00:00.000Z");
const said = (id: string, by: string, minutesAgo: number, over: Partial<Message> = {}): Message =>
  ({
    id,
    channelId: "c1",
    author: { type: by === "atlas" ? "agent" : "person", id: by },
    body: "",
    createdAt: new Date(NOW - minutesAgo * MIN).toISOString(),
    ...over,
  }) as Message;
const run = (over: Partial<LiveRun> = {}): LiveRun => ({
  runId: "old",
  agentId: "ada",
  channelId: "c1",
  threadId: null,
  status: "running",
  triggerMessageId: "ask",
  startedAt: NOW - 20 * MIN,
  workingSince: NOW - 20 * MIN,
  ...over,
});
/** Bia asked twenty minutes ago; then these came. */
const line = (later: Message[], { me = "ana", runs = [run()] }: { me?: string; runs?: LiveRun[] } = {}) =>
  runsOnLine(runs, [said("ask", "bia", 21), ...later], me, steerStore.get());
const minutes = (r: LiveRun | undefined) => (NOW - (r?.workingSince ?? 0)) / MIN;
const steered = (messageId: string) =>
  steerStore.apply({ type: "agent.run.steered", channelId: "c1", runId: "old", agentId: "ada", messageId });

test("a message it hasn't taken in: it is on another request, for as long as it has been", () => {
  const [on] = line([said("new", "ana", 1)]);
  expect(on?.behind).toBe("other");
  expect(minutes(on)).toBe(20);
});

test("nothing new from a person since it began: its step, as ever", () => {
  expect(line([])[0]?.behind).toBeUndefined();
  expect(line([said("note", "atlas", 1)])[0]?.behind).toBeUndefined();
  // A line the workspace posts in a person's name.
  expect(line([said("missed", "ana", 1, { meta: { bodyCode: "call_missed" } })])[0]?.behind).toBeUndefined();
  // Work a routine or another agent started after the newest message.
  expect(line([said("new", "ana", 21)])[0]?.behind).toBeUndefined();
});

test("a message handed to it waits for its pause, then its time counts from that message", () => {
  steered("new");
  expect(line([said("new", "ana", 3)])[0]?.behind).toBe("next");
  steerStore.apply({ type: "agent.run.read", channelId: "c1", runId: "old", agentId: "ada", messageIds: ["new"] });
  const [on] = line([said("new", "ana", 3)]);
  expect(on?.behind).toBeUndefined();
  expect(minutes(on)).toBe(3);
});

test("who asked keeps seeing its step while others talk, until they write something else themselves", () => {
  expect(line([said("chat", "caio", 1)], { me: "bia" })[0]?.behind).toBeUndefined();
  expect(line([said("chat", "caio", 1)])[0]?.behind).toBe("other");
  expect(line([said("more", "bia", 2), said("chat", "caio", 1)], { me: "bia" })[0]?.behind).toBe("other");
  // Long work whose run this app hasn't heard: its card says who asked.
  const unheard = { ...run({ triggerMessageId: undefined }), askedById: "bia" };
  expect(line([said("chat", "caio", 1)], { me: "bia", runs: [unheard] })[0]?.behind).toBeUndefined();
  expect(line([said("chat", "caio", 1)], { runs: [unheard] })[0]?.behind).toBe("other");
});

test("whose message it took in keeps seeing its step too while others talk", () => {
  steered("new");
  steerStore.apply({ type: "agent.run.read", channelId: "c1", runId: "old", agentId: "ada", messageIds: ["new"] });
  const [on] = line([said("new", "ana", 3), said("chat", "caio", 1)]);
  expect(on?.behind).toBeUndefined();
  expect(minutes(on)).toBe(3);
});

test("an answer to the agent's own question and a message the server doesn't have are no new request", () => {
  expect(line([said("a", "ana", 1, { meta: { answersQuestionId: "q1" } })])[0]?.behind).toBeUndefined();
  expect(line([said("f", "ana", 1, { local: "failed" })])[0]?.behind).toBeUndefined();
  expect(line([said("p", "ana", 1, { local: "pending" })])[0]?.behind).toBeUndefined();
});

test("two turns of one agent: the line speaks for the one the newest message started", () => {
  const fresh = run({ runId: "fresh", triggerMessageId: "new", startedAt: NOW - MIN, workingSince: NOW - MIN });
  const runs = line([said("new", "ana", 1)], { runs: [run(), fresh] });
  expect(turnAtWork(runs, "ada")?.runId).toBe("fresh");
  expect(barEntries(runs, [], String, String)[0]?.behind).toBeUndefined();
  // A row only this app guessed says nothing the server has: the work it does have speaks.
  const guess = line([said("new", "ana", 1)], { runs: [run(), { ...fresh, provisional: true }] });
  expect(turnAtWork(guess, "ada")?.runId).toBe("old");
});
