import { expect, test } from "bun:test";
import { mayReviseMessage, queueMessageAck } from "../src/api/message-history";
import type { Ack } from "../src/api/message-history-api";
import type { ApiClient, Message } from "../src/index";

const incoming = {
  id: "message",
  channelId: "channel",
  createdAt: "2025-01-01T00:00:00.123Z",
  author: { type: "person", id: "writer" },
  meta: {},
} as Message;
test("client batches delivery and read by exact version, destination and identity", async () => {
  const sent: { channel: string; user: string; acks: Ack[] }[] = [];
  const api = {
    messageHistory: {
      acknowledge: async (_: string, channel: string, acks: Ack[], user: string) => {
        sent.push({ channel, user, acks });
      },
    },
  } as unknown as ApiClient;
  for (const read of [false, true, true, false]) queueMessageAck(api, "org", "reader", incoming, read);
  queueMessageAck(api, "org", "reader", { ...incoming, editedAt: "2025-01-01T00:00:10.123Z" }, false);
  queueMessageAck(api, "org", "writer", incoming, true);
  queueMessageAck(api, "org", "reader", { ...incoming, deletedAt: incoming.createdAt }, true);
  queueMessageAck(api, "org", "another", incoming, false);
  await Bun.sleep(230);
  expect(sent).toEqual([
    {
      channel: "channel",
      user: "reader",
      acks: [
        { id: "message", version: incoming.createdAt, read: true },
        { id: "message", version: "2025-01-01T00:00:10.123Z", read: false },
      ],
    },
    { channel: "channel", user: "another", acks: [{ id: "message", version: incoming.createdAt, read: false }] },
  ]);
});
test("the human author can edit remotely persisted messages, not other people's or an agent's", () => {
  expect(mayReviseMessage(incoming, "writer")).toBe(true);
  expect(mayReviseMessage(incoming, "reader")).toBe(false);
  expect(mayReviseMessage({ ...incoming, author: { id: "writer", type: "agent" } }, "writer")).toBe(false);
});
