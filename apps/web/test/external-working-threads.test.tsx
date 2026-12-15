import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { alertsFixture } from "./alerts-fixture";
import { ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { forumFixture } from "./forum-fixture";
import { renderApp, screen, settle } from "./render";

/**
 * An external agent's "is answering" (`set_working`, ADR 0281 §6) everywhere it answers in a thread: a channel's thread
 * in the panel beside it, the line under a message of the channel's timeline it answers under, a forum post's thread and
 * an alert's, both in the panel over their board. The row is the thread's (its events name the thread's root), kept
 * through an interim post, gone with `agent.idle`, and the root's receipt never says it answered.
 */

afterEach(() => cleanup());

type Sock = { push: (frame: unknown) => void; open: () => void };
const push = (socket: Sock, event: Record<string, unknown>) =>
  act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(5);
};
const live = async (r: { sockets: { last: () => Sock } }) => {
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  return socket;
};

/** Atlas is the external agent here; `wake-1` its wake for the message `asked`. */
const wake = { agentId: ATLAS_ID, runId: "wake-1" };
const ANSWERING = "Atlas está respondendo…";

const message = (id: string, threadId: string | null, over: Partial<Message> = {}): Message =>
  ({
    id,
    channelId: ENG_ID,
    threadId,
    author: { type: "person", id: "u-walter" },
    body: "@atlas consegue ver isso?",
    mentionedAgentIds: [ATLAS_ID],
    agentRunId: null,
    createdAt: new Date().toISOString(),
    ...over,
  }) as Message;

/** Its post in the thread, as `publishMessageCreated` sends it: no run of ours, `meta.external`. */
const posted = (id: string, threadId: string, interim: boolean, body: string) => {
  const m = message(id, threadId, {
    author: { type: "agent", id: ATLAS_ID },
    body,
    mentionedAgentIds: [],
    meta: { external: interim ? { interim: true } : {} },
  });
  return { type: "message.created", messageId: id, message: m };
};

const tails = () => [...document.querySelectorAll(".working-tail")] as HTMLElement[];
const panel = () => document.querySelector(".thread-panel") as HTMLElement | null;
const panelTail = () => panel()?.querySelector(".working-tail") as HTMLElement | null;

/** Its row in the panel: its words only, no stop, the channel's own timeline without a row of it. */
async function expectRowInPanel(socket: Sock, root: string, asked: string) {
  await push(socket, { type: "message.claimed", ...wake, messageId: asked });
  await push(socket, { type: "agent.thinking", ...wake, threadId: root, external: true });
  await settle(3);
  expect(panelTail()?.querySelector(".ac-typing__text")?.textContent).toBe(ANSWERING);
  expect(tails()).toHaveLength(1);
  expect(screen().queryByRole("button", { name: "Parar o Atlas" })).toBeNull();
  // An interim post shows in the thread and the row stays.
  await push(socket, posted("p-interim", root, true, "Lendo os logs…"));
  await settle(3);
  expect(panel()?.textContent).toContain("Lendo os logs…");
  expect(panelTail()?.querySelector(".ac-typing__text")?.textContent).toBe(ANSWERING);
  // The answer, then the server's word on it: the row goes.
  await push(socket, posted("p-answer", root, false, "Resolvido: a chave da sessão tinha expirado."));
  await push(socket, { type: "agent.idle", ...wake, threadId: root });
  await push(socket, { type: "message.handled", ...wake, messageId: asked, status: "done" });
  await settle(4);
  expect(panel()?.textContent).toContain("Resolvido: a chave da sessão tinha expirado.");
  expect(tails()).toEqual([]);
}

test("a channel's thread in the panel: the row there, not in the channel; the root's receipt never says it answered", async () => {
  const state = seedState();
  state.messages.push(message("m-asked", "m-1"));
  const api = createFakeApi(state);
  await (api.threads as never as { openByReply: (org: string, root: string, at: string) => Promise<void> }).openByReply(
    ORG_ID,
    "m-1",
    new Date().toISOString(),
  );
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api });
  await settle(8);
  expect(panel()).toBeTruthy();
  const socket = await live(r);
  await expectRowInPanel(socket, "m-1", "m-asked");
  // m-1 asked Ada, not Atlas: Atlas's answer in its thread is m-asked's, never m-1's.
  const rootRow = screen()
    .queryAllByRole("article")
    .find((a) => a.textContent?.includes("o login está devolvendo 401") && !panel()?.contains(a)) as HTMLElement;
  const label = rootRow.querySelector(".ac-receipt__check")?.getAttribute("aria-label");
  expect(label).toContain("Ada");
  expect(label).not.toContain("Atlas");
});

test("asked in the channel's timeline: 'is replying in the thread' under the message, no row at the channel's end", async () => {
  const state = seedState();
  state.messages.push(message("m-top", null, { body: "@atlas o deploy de hoje passou?" }));
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  const socket = await live(r);
  await push(socket, { type: "message.claimed", ...wake, messageId: "m-top" });
  await push(socket, { type: "agent.thinking", ...wake, threadId: "m-top", external: true });
  await settle(3);
  const row = screen()
    .queryAllByRole("article")
    .find((a) => a.textContent?.includes("o deploy de hoje passou?")) as HTMLElement;
  expect(within(row).getByRole("button", { name: /Atlas está respondendo na thread/ })).toBeTruthy();
  expect(tails()).toEqual([]);
  await push(socket, { type: "agent.idle", ...wake, threadId: "m-top" });
  await settle(3);
  expect(within(row).queryByRole("button", { name: /respondendo na thread/ })).toBeNull();
});

test("a forum post's thread, in the panel over the board: the row there, and the board reads again on the answer", async () => {
  const state = seedState();
  state.messages.push(message("m-asked", "m-1"));
  const api = createFakeApi(state);
  forumFixture(api, state);
  const forum = api.forum;
  let reads = 0;
  api.forum = (org, channel) => {
    const f = forum?.(org, channel);
    if (!f) throw new Error("no forum");
    return {
      ...f,
      list: async (page) => {
        reads++;
        return f.list(page);
      },
    };
  };
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  await click(screen().getByText("Planning the next release"));
  await settle(6);
  expect(screen().getByRole("complementary", { name: "Thread" })).toBeTruthy();
  const socket = await live(r);
  const before = reads;
  await expectRowInPanel(socket, "m-1", "m-asked");
  // Its posts in the post's thread move the board (replies, last activity) as anyone's do.
  expect(reads).toBeGreaterThan(before);
  // The board itself never draws a row of it.
  expect(document.querySelector(".forum-board .working-tail, .forum-list .working-tail")).toBeNull();
});

test("an alert's thread, in the panel over the alerts list: the row there and gone on the answer", async () => {
  const state = seedState();
  state.messages.push(message("m-asked", "m-1"));
  const api = createFakeApi(state);
  alertsFixture(api, state);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  await click(within(screen().getByRole("list", { name: "Alertas" })).getByRole("button", { name: "RDS CPU high" }));
  await settle(6);
  expect(screen().getByRole("complementary", { name: "Thread" })).toBeTruthy();
  const socket = await live(r);
  await expectRowInPanel(socket, "m-1", "m-asked");
});
