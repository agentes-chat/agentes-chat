import { expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next from "i18next";
import type { ActiveRun, ChannelEvent, Message } from "../src/api/types";
import { answeringStep, barStep } from "../src/lib/work";
import { applyReceiptEvent, receiptView, seedReceipt } from "../src/realtime/receipts";
import {
  applyChannelEvent,
  emptyStreams,
  inMainTimeline,
  type LiveRun,
  liveThreadWorker,
  reconcileRuns,
  repliesUnder,
  replyingUnder,
} from "../src/realtime/streams";

/**
 * An external agent's "is answering" (`set_working`, ADR 0281 §6): the wake's id stands for a run that doesn't exist,
 * so the row has nothing to stop and says only that it answers; the receipt reads seen once handed off, answering while
 * it says so, and answered only on its answer, never on an interim post.
 */

const where = { channelId: "c1", agentId: "grok", runId: "wake-1" };
const asked = {
  id: "m1",
  channelId: "c1",
  threadId: null,
  author: { type: "person", id: "u1" },
  mentionedAgentIds: ["grok"],
  meta: {},
} as unknown as Message;
const reply = (meta: Record<string, unknown>) =>
  ({
    type: "message.created",
    channelId: "c1",
    messageId: "r1",
    message: {
      id: "r1",
      channelId: "c1",
      threadId: "m1",
      agentRunId: null,
      author: { type: "agent", id: "grok" },
      meta,
    },
  }) as unknown as ChannelEvent;

const phase = (state: ReturnType<typeof seedReceipt>) => state.m1?.agents.find(([id]) => id === "grok")?.[1];

test("the receipt: seen once handed off, answering on set_working, still answering on an interim post, answered on the answer", () => {
  let s = seedReceipt({}, asked);
  expect(phase(s)).toBe("picked");
  // The hand-off: run.finished, then released (seen).
  s = applyReceiptEvent(s, {
    type: "message.routed",
    channelId: "c1",
    messageId: "m1",
    seenBy: ["grok"],
    pickedBy: ["grok"],
    runs: [{ agentId: "grok", runId: "run-1" }],
    strategy: "mention",
  });
  s = applyReceiptEvent(s, {
    type: "run.finished",
    channelId: "c1",
    threadId: "m1",
    agentId: "grok",
    runId: "run-1",
    status: "done",
  });
  s = applyReceiptEvent(s, {
    type: "agent.run.released",
    channelId: "c1",
    threadId: "m1",
    agentId: "grok",
    runId: "run-1",
    messageId: "m1",
  });
  expect(phase(s)).toBe("seen");
  expect(receiptView(s.m1).status).toBeNull();
  s = applyReceiptEvent(s, { type: "message.claimed", ...where, messageId: "m1" });
  expect(phase(s)).toBe("claimed");
  expect(receiptView(s.m1).status).toEqual({ kind: "claimed", agents: ["grok"] });
  s = applyReceiptEvent(s, reply({ external: { interim: true } }));
  expect(phase(s)).toBe("claimed");
  // Its answer by itself says nothing: the server's message.handled, right after it, names the message it answers.
  s = applyReceiptEvent(s, reply({ external: {} }));
  expect(phase(s)).toBe("claimed");
  s = applyReceiptEvent(s, { type: "message.handled", ...where, messageId: "m1", status: "done" } as ChannelEvent);
  expect(phase(s)).toBe("handled");
  // Its time ran out without an answer: seen again (another message's receipt).
  let t = applyReceiptEvent(seedReceipt({}, asked), { type: "message.claimed", ...where, messageId: "m1" });
  t = applyReceiptEvent(t, { type: "agent.run.released", ...where, threadId: "m1", messageId: "m1" });
  expect(phase(t)).toBe("seen");
});

test("the row: an external agent's 'is answering', nothing to stop, kept by the server's list and gone on agent.idle", () => {
  let s = applyChannelEvent(emptyStreams, {
    type: "agent.thinking",
    ...where,
    threadId: "m1",
    external: true,
  } as ChannelEvent);
  expect(s.runs["wake-1"]).toMatchObject({ agentId: "grok", status: "thinking", external: true });
  const active: ActiveRun = {
    runId: "wake-1",
    agentId: "grok",
    channelId: "c1",
    threadId: "m1",
    status: "running",
    triggerMessageId: "m1",
    external: true,
  };
  // A reload makes the row from the list alone, flagged too.
  const fresh = reconcileRuns(emptyStreams, "c1", [active]);
  expect(fresh.runs["wake-1"]?.external).toBe(true);
  s = reconcileRuns(s, "c1", [active]);
  expect(s.runs["wake-1"]?.external).toBe(true);
  s = applyChannelEvent(s, { type: "agent.idle", ...where, threadId: "m1" } as ChannelEvent);
  expect(s.runs["wake-1"]).toBeUndefined();
});

test("its line says it is answering, in the words of '{{name}} is answering…'", () => {
  for (const [lng, words] of [
    ["en", "is answering…"],
    ["es", "está respondiendo…"],
  ] as const) {
    const i18n = i18next.createInstance();
    void i18n.init({ lng, fallbackLng: "en", resources, initAsync: false });
    expect(answeringStep(i18n.t, "Nicole")).toBe(words);
    expect(barStep(i18n.t, { status: "thinking", external: true }, lng, Date.now(), "Nicole")).toBe(words);
    // An agent of ours still says what it does.
    expect(barStep(i18n.t, { status: "thinking" }, lng, Date.now(), "Nicole")).not.toBe(words);
  }
});

/**
 * In a thread (a channel's, a forum post's, an alert's), the wake's place is the thread's root, not the message that
 * woke it: the row is the thread's, the receipt is the reply's, and the root is never said to be answered by it.
 */
test("in a thread: the row is the thread's, the receipt the reply's, and its answer never marks the root", () => {
  const root = {
    id: "root",
    channelId: "c1",
    threadId: null,
    author: { type: "person", id: "u2" },
    mentionedAgentIds: [],
    meta: {},
  } as unknown as Message;
  const inThread = { ...asked, id: "m2", threadId: "root" } as Message;
  const wake = { channelId: "c1", agentId: "grok", runId: "wake-2" };
  let r = seedReceipt(seedReceipt({}, root), inThread);
  r = applyReceiptEvent(r, { type: "message.claimed", ...wake, messageId: "m2" });
  r = applyReceiptEvent(r, { type: "agent.thinking", ...wake, threadId: "root", external: true } as ChannelEvent);
  const grokOn = (id: string) => r[id]?.agents.find(([a]) => a === "grok")?.[1];
  expect(grokOn("m2")).toBe("claimed");
  expect(grokOn("root")).toBeUndefined();
  const post = (id: string, meta: Record<string, unknown>) =>
    ({
      type: "message.created",
      channelId: "c1",
      messageId: id,
      message: {
        id,
        channelId: "c1",
        threadId: "root",
        agentRunId: null,
        author: { type: "agent", id: "grok" },
        meta,
      },
    }) as unknown as ChannelEvent;
  r = applyReceiptEvent(r, post("p1", { external: { interim: true } }));
  expect(grokOn("m2")).toBe("claimed");
  expect(grokOn("root")).toBeUndefined();
  // Its answer has no run of ours: the server's message.handled names the messages it answers.
  r = applyReceiptEvent(r, post("p2", { external: {} }));
  expect(grokOn("root")).toBeUndefined();
  r = applyReceiptEvent(r, { type: "message.handled", ...wake, messageId: "m2", status: "done" } as ChannelEvent);
  expect(grokOn("m2")).toBe("handled");
  expect(grokOn("root")).toBeUndefined();

  // The row: in the thread, not the channel's own timeline, kept through the interim post, gone on agent.idle.
  let s = applyChannelEvent(emptyStreams, {
    type: "agent.thinking",
    ...wake,
    threadId: "root",
    external: true,
  } as ChannelEvent);
  const row = s.runs["wake-2"];
  expect(row).toMatchObject({ threadId: "root", external: true });
  expect(inMainTimeline(row as LiveRun, new Set(["root"]))).toBe(false);
  expect(liveThreadWorker(s, "c1", "root")).toBe("grok");
  s = applyChannelEvent(s, post("p1", { external: { interim: true } }));
  expect(s.runs["wake-2"]).toBeDefined();
  s = applyChannelEvent(s, post("p2", { external: {} }));
  s = applyChannelEvent(s, { type: "agent.idle", ...wake, threadId: "root" } as ChannelEvent);
  expect(s.runs["wake-2"]).toBeUndefined();
  expect(liveThreadWorker(s, "c1", "root")).toBeNull();
});

test("asked in a channel's timeline: 'is replying in the thread' under the message, never the channel's last row", () => {
  const s = applyChannelEvent(emptyStreams, {
    type: "agent.thinking",
    ...where,
    threadId: "m1",
    external: true,
  } as ChannelEvent);
  const row = s.runs["wake-1"] as LiveRun;
  expect(inMainTimeline(row, new Set(["m1"]))).toBe(false);
  expect(repliesUnder(row, "m1")).toBe(true);
  expect(replyingUnder([row], new Set(["m1"]), new Set()).get("m1")).toEqual(["grok"]);
  // Once its thread has a line (an interim post opened it), that line says it works instead.
  expect(replyingUnder([row], new Set(["m1"]), new Set(["m1"])).size).toBe(0);
  expect(liveThreadWorker(s, "c1", "m1")).toBe("grok");
});
