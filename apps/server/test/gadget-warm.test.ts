import { expect, test } from "bun:test";
import type { Database } from "@agenteschat/db";
import { createGadgetSockets } from "../src/realtime/gadgets";

/** A gadget socket that is already past its hello: the person's DM with one agent is open. */
function connected(warm?: (where: { orgId: string; channelId: string; userId: string }) => Promise<void>) {
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  const sockets = createGadgetSockets({
    db: {} as Database,
    pubsub: {} as never,
    voice: () => undefined,
    voiceOut: () => null,
    log: log as never,
    warm,
  });
  const ws = { data: { kind: "gadget", session: null }, readyState: 1, send() {}, close() {} } as never as Parameters<
    typeof sockets.open
  >[0];
  sockets.open(ws);
  const session = (ws as unknown as { data: { session: Record<string, unknown> } }).data.session;
  session.gadget = { id: "g1", orgId: "org1", userId: "u1" };
  session.channelId = "dm1";
  const say = (frame: Record<string, unknown>) => sockets.message(ws, JSON.stringify(frame));
  return { say };
}

test("the button going down warms what will answer, once, and the recording that follows does not warm it again", async () => {
  const warmed: unknown[] = [];
  const { say } = connected(async (where) => void warmed.push(where));
  await say({ type: "talk.begin" });
  await say({ type: "talk.start" });
  await say({ type: "talk.begin" });
  expect(warmed).toEqual([{ orgId: "org1", channelId: "dm1", userId: "u1" }]);
});

test("a Charm that only says talk.start (an older firmware) warms at that point", async () => {
  const warmed: unknown[] = [];
  const { say } = connected(async (where) => void warmed.push(where));
  await say({ type: "talk.start" });
  expect(warmed).toHaveLength(1);
});

test("a warm-up that fails, or a server that warms nothing, changes nothing for the talk", async () => {
  const { say } = connected(async () => {
    throw new Error("computer asleep");
  });
  await say({ type: "talk.begin" });
  await say({ type: "talk.start" });
  const none = connected();
  await none.say({ type: "talk.begin" });
});
