import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { keys, type Message, type ThreadInfo } from "@agenteschat/client";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { applyThreadEvent } from "@/realtime/context";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** Threads: each row says its unread replies, and "Marcar tudo como lido" reads them all. */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

test("a row with unread replies carries the pill and its count; Marcar tudo como lido clears them", async () => {
  const state = seedState();
  state.messages.push({
    id: "t-1",
    channelId: ENG_ID,
    threadId: "m-1",
    author: { type: "agent", id: ADA_ID },
    body: "pronto",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 30 * 60_000).toISOString(),
    meta: {},
  } as Message);
  const api = createFakeApi(state);
  await state.openThread?.(ORG_ID, "m-1", new Date(NOW.getTime() - 31 * 60_000).toISOString());
  state.unreadThreads = 1;
  let unread = 120;
  const list = api.threads.list.bind(api.threads);
  api.threads.list = async (...args: Parameters<typeof list>) => {
    const r = await list(...args);
    return { ...r, threads: r.threads.map((t) => (t.id === "m-1" ? { ...t, unread } : t)) };
  };
  await renderApp(`/org/${ORG_ID}/threads`, { api });
  await settle(8);
  const row = () => screen().getByRole("main").querySelector<HTMLElement>(".thread-row[data-unread]");
  expect(row()?.querySelector(".sidebar__unread--quiet")?.textContent).toBe("99+");

  unread = 0;
  const button = screen().getByRole("button", { name: "Marcar tudo como lido" });
  await act(async () => {
    fireEvent.click(button);
  });
  await settle(8);
  expect(state.calls.some((c) => c.method === "reads.markAllThreadsRead")).toBe(true);
  expect(row()).toBeNull();
  expect(screen().queryByRole("button", { name: "Marcar tudo como lido" })).toBeNull();
});

test("in the channel, a thread's line reads unread with the red count of mentions of me; reading the thread clears it", async () => {
  const state = seedState();
  state.messages.push({
    id: "t-1",
    channelId: ENG_ID,
    threadId: "m-1",
    author: { type: "agent", id: ADA_ID },
    body: "@ana pode olhar?",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 30 * 60_000).toISOString(),
    meta: {},
  } as Message);
  const api = createFakeApi(state);
  await state.openThread?.(ORG_ID, "m-1", new Date(NOW.getTime() - 31 * 60_000).toISOString());
  let seen = { unread: 1, mentions: 1 };
  const inChannel = api.threads.inChannel.bind(api.threads);
  api.threads.inChannel = async (...args: Parameters<typeof inChannel>) => {
    const r = await inChannel(...args);
    return { ...r, threads: r.threads.map((t) => (t.id === "m-1" ? { ...t, ...seen } : t)) };
  };
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  const line = () => screen().getByRole("button", { name: /1 resposta/ });
  expect(line().hasAttribute("data-unread")).toBe(true);
  expect(within(line()).getByRole("img", { name: "1 menção a você" }).textContent).toBe("1");

  seen = { unread: 0, mentions: 0 };
  await act(async () => {
    fireEvent.click(line());
  });
  await settle(8);
  expect(state.calls.some((c) => c.method === "reads.markThreadRead" && c.args[1] === "m-1")).toBe(true);
  expect(line().hasAttribute("data-unread")).toBe(false);
  expect(within(line()).queryByRole("img", { name: /menç/ })).toBeNull();
});

test("the thread open in the panel never lights its own line, while the channel's list still says it unread", async () => {
  const state = seedState();
  state.messages.push({
    id: "t-1",
    channelId: ENG_ID,
    threadId: "m-1",
    author: { type: "agent", id: ADA_ID },
    body: "@ana pode olhar?",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 30 * 60_000).toISOString(),
    meta: {},
  } as Message);
  const api = createFakeApi(state);
  await state.openThread?.(ORG_ID, "m-1", new Date(NOW.getTime() - 31 * 60_000).toISOString());
  // The list a new reply refetches while the read is on its way: still unread, still mentioning me.
  const inChannel = api.threads.inChannel.bind(api.threads);
  api.threads.inChannel = async (...args: Parameters<typeof inChannel>) => {
    const r = await inChannel(...args);
    return { ...r, threads: r.threads.map((t) => (t.id === "m-1" ? { ...t, unread: 1, mentions: 1 } : t)) };
  };
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  const line = () => screen().getByRole("button", { name: /1 resposta/ });
  await act(async () => {
    fireEvent.click(line());
  });
  await settle(8);
  expect(line().getAttribute("aria-pressed")).toBe("true");
  expect(line().hasAttribute("data-unread")).toBe(false);
  expect(within(line()).queryByRole("img", { name: /menç/ })).toBeNull();
});

test("a thread.updated event keeps my following, unread and mentions from the cached thread (it never carries them)", () => {
  const qc = new QueryClient();
  const key = keys.threadInfo(ORG_ID, "m-1");
  const mine = {
    id: "m-1",
    channelId: ENG_ID,
    title: "Antes",
    canManage: true,
    following: false,
    unread: 2,
    mentions: 1,
  };
  qc.setQueryData(key, mine as unknown as ThreadInfo);
  const { canManage: _, following: __, unread: ___, mentions: ____, ...shared } = mine;
  applyThreadEvent(qc, ORG_ID, {
    type: "thread.updated",
    channelId: ENG_ID,
    threadId: "m-1",
    change: "title",
    thread: { ...shared, title: "Depois" } as unknown as ThreadInfo,
  });
  expect(qc.getQueryData(key)).toMatchObject({
    title: "Depois",
    canManage: true,
    following: false,
    unread: 2,
    mentions: 1,
  });
});
