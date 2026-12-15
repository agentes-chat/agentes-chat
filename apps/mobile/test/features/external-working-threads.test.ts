import { expect, test } from "bun:test";
import {
  applyChannelEvent,
  applyReceiptEvent,
  type ChannelEvent,
  emptyStreams,
  inMainTimeline,
  type LiveRun,
  type Message,
  replyingUnder,
  seedReceipt,
} from "@agenteschat/client";
import { barStep } from "@agenteschat/client/lib/work";
import { resources } from "@agenteschat/i18n";
import i18next from "i18next";
import { stoppableInLine, workingEntries } from "../../src/features/chat/logic";
import { chatScreenSource } from "./chat-screen-source";

/**
 * The phone's thread screen (a channel's thread, a forum post's, an alert's: all the same screen, `chatHref(channel,
 * id)`) and its receipts, for an external agent's "is answering" (`set_working`, ADR 0281 §6). The live reducer is the
 * shared one (`applyChannelEvent`, `applyReceiptEvent`): the row is the thread's, and its answer never marks the root.
 */

const source = (path: string) => Bun.file(new URL(`../../src/${path}`, import.meta.url).pathname).text();
const wake = { channelId: "c1", agentId: "nicole", runId: "wake-1" };
const thinking = (threadId: string) => ({ type: "agent.thinking", ...wake, threadId, external: true }) as ChannelEvent;
/** Which runs a screen shows, as `useChatData` filters them. */
const shown = (runs: LiveRun[], threadId: string | null, topIds: Set<string>) =>
  runs.filter((r) => (threadId ? r.threadId === threadId : inMainTimeline(r, topIds)));

test("the thread screen shows its row and the channel's doesn't; asked in the channel, the line under the message", () => {
  const s = applyChannelEvent(emptyStreams, thinking("root"));
  const runs = Object.values(s.runs);
  expect(shown(runs, "root", new Set(["root"]))).toHaveLength(1);
  expect(shown(runs, null, new Set(["root"]))).toEqual([]);
  expect(shown(runs, "other", new Set(["root"]))).toEqual([]);
  // In the channel: "Nicole is replying in the thread" under the message, until its thread has a link.
  expect(replyingUnder(runs, new Set(["root"]), new Set()).get("root")).toEqual(["nicole"]);
  // Its line says it is answering, and there is nothing to stop.
  const i18n = i18next.createInstance();
  void i18n.init({ lng: "es", fallbackLng: "en", resources, initAsync: false });
  const row = shown(runs, "root", new Set())[0] as LiveRun;
  expect(workingEntries([row], [], () => "Nicole").map((e) => e.id)).toEqual(["nicole"]);
  expect(barStep(i18n.t, row, "es", Date.now(), "Nicole")).toBe("está respondiendo…");
  expect(stoppableInLine([row])).toEqual([]);
});

test("the screen filters by thread, and the forum and alerts open the post's thread on that same screen", async () => {
  expect(chatScreenSource()).toContain("r.threadId === threadId : inMainTimeline(r, topIds)");
  expect(await source("features/chat/Forum.tsx")).toContain("router.push(chatHref(channel, id))");
  expect(await source("features/chat/Alerts.tsx")).toContain("router.push(chatHref(channel, row.m.id))");
});

test("receipts in a thread: the reply that woke it reads answering, then answered; the root never reads it", () => {
  const person = (id: string, threadId: string | null, mentioned: string[]) =>
    ({
      id,
      channelId: "c1",
      threadId,
      author: { type: "person", id: "u1" },
      mentionedAgentIds: mentioned,
      meta: {},
    }) as unknown as Message;
  const post = (id: string, interim: boolean) =>
    ({
      type: "message.created",
      channelId: "c1",
      messageId: id,
      message: {
        id,
        channelId: "c1",
        threadId: "root",
        agentRunId: null,
        author: { type: "agent", id: "nicole" },
        meta: { external: interim ? { interim: true } : {} },
      },
    }) as unknown as ChannelEvent;
  let r = seedReceipt(seedReceipt({}, person("root", null, [])), person("asked", "root", ["nicole"]));
  r = applyReceiptEvent(r, { type: "message.claimed", ...wake, messageId: "asked" });
  r = applyReceiptEvent(r, thinking("root"));
  r = applyReceiptEvent(r, post("p1", true));
  const on = (id: string) => r[id]?.agents.find(([a]) => a === "nicole")?.[1];
  expect(on("asked")).toBe("claimed");
  r = applyReceiptEvent(r, post("p2", false));
  r = applyReceiptEvent(r, { type: "message.handled", ...wake, messageId: "asked", status: "done" } as ChannelEvent);
  expect(on("asked")).toBe("handled");
  expect(on("root")).toBeUndefined();
});
