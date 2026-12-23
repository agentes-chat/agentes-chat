import { expect, test } from "bun:test";
import type { ThreadInfo } from "@agenteschat/client";
import { message, openChat } from "../chat";
import { ADA_ID, controls, seedState } from "../render";

/** Opens a thread, started by an agent's message, and gives what its bar says. */
async function barOf(state: ThreadInfo["state"], meta?: Record<string, unknown>) {
  const seed = seedState();
  const root = message({ body: "Fix the cart", author: { type: "agent", id: ADA_ID }, ...(meta ? { meta } : {}) });
  seed.messages = [root];
  await openChat({
    state: seed,
    threadId: root.id,
    server: (api) => {
      const { get } = api.threads;
      api.threads.get = async (org, id) => ({ ...(await get(org, id)), state });
      api.code.task = async () => ({
        id: "ct1",
        threadId: root.id,
        provider: "t3",
        title: "Fix the cart",
        project: "acme/shop",
        state: "completed",
        text: null,
        url: null,
        prUrl: null,
        prState: null,
        ci: null,
        canControl: true,
        updatedAt: root.createdAt,
      });
    },
  });
  return controls().find((name) => name.includes("Fix the cart"));
}

test("a coding thread's bar says it is closed or archived first, then its agent's work", async () => {
  const work = "Ada via T3 Code · Done";
  const meta = { codingTask: { id: "ct1" } };
  expect(await barOf("open", meta)).toContain(`Fix the cart, ${work}`);
  expect(await barOf("closed", meta)).toContain(`Fix the cart, Closed · ${work}`);
  expect(await barOf("archived", meta)).toContain(`Fix the cart, Archived · ${work}`);
});

test("so does any other thread's, archived, before where it is", async () => {
  expect(await barOf("open")).toContain("Fix the cart, Thread in #eng");
  expect(await barOf("closed")).toContain("Fix the cart, Closed thread in #eng");
  expect(await barOf("archived")).toContain("Fix the cart, Archived · Thread in #eng");
});
