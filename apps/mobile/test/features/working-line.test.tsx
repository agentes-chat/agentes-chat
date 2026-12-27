import { expect, test } from "bun:test";
import type { LiveRun, Message } from "@agenteschat/client";
import { ADA_ID, ENG_ID, show, words } from "../render";

const { WorkingLine } = await import("../../src/features/chat/LiveRows");

const ago = (min: number) => Date.now() - min * 60_000;
const said = (id: string, by: string, min: number) =>
  ({
    id,
    channelId: ENG_ID,
    author: { type: "person", id: by },
    body: "",
    createdAt: new Date(ago(min)).toISOString(),
  }) as Message;
const run: LiveRun = {
  runId: "r1",
  agentId: ADA_ID,
  channelId: ENG_ID,
  threadId: null,
  status: "running",
  triggerMessageId: "ask",
  startedAt: ago(20),
  workingSince: ago(20),
};

test("under a new message its work isn't on, the line says it is on an earlier request, never its step", async () => {
  const asked = said("ask", "u-joao", 21);
  await show(<WorkingLine runs={[run]} consults={[]} meId="u-walter" messages={[asked]} />);
  expect(words()).toContain("writing…");
  await show(<WorkingLine runs={[run]} consults={[]} meId="u-walter" messages={[asked, said("new", "u-walter", 1)]} />);
  expect(words()).toContain("still on an earlier request");
  expect(words()).toContain("20 min");
  expect(words()).not.toContain("writing…");
});
