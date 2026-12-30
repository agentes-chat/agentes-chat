import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CallView } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { openMenu } from "./catalog";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedDm, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

const click = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
  await settle(8);
};

const HEARS = "Só vê e ouve o que acontecer a partir daí.";
const COMING = `Atlas está entrando. ${HEARS}`;
const atlas = (joinedAt: string | null): CallView["participants"][number] => ({
  kind: "agent",
  id: ATLAS_ID,
  guest: true,
  state: joinedAt ? "in" : "joining",
  voice: "on",
  joinedAt,
});

/** In my direct call with Ada, on its page, Atlas brought into it (`joinedAt` null: still on the way). */
async function inCall({ visits = true, joinedAt = null as string | null, came = true, guest = false } = {}) {
  const state = seedState();
  const channelId = seedDm(state, { type: "agent", id: ADA_ID });
  const call: CallView = {
    id: "call-ada",
    channelId,
    kind: "dm",
    state: "live",
    startedAt: NOW.toISOString(),
    endedAt: null,
    endReason: null,
    ...(guest && { guest: true as const }),
    participants: [
      { kind: "agent", id: ADA_ID, state: "in", voice: "on", joinedAt: NOW.toISOString() },
      ...(came ? [atlas(joinedAt)] : []),
    ],
  };
  state.voiceCalls = fakeVoiceCalls({ visits, live: [call] });
  const r = await renderApp(`/org/${ORG_ID}/call/${channelId}`, { api: createFakeApi(state) });
  await settle(6);
  const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
  await act(async () => socket.open());
  await click(screen().getByRole("button", { name: "Entrar" }));
  const says = async (participants: CallView["participants"]) => {
    const now = { ...(state.voiceCalls?.live[0] as CallView), participants };
    if (state.voiceCalls) state.voiceCalls.live = [now];
    await act(async () =>
      socket.push({ type: "event", scope: "channel", event: { type: "call.updated", channelId, call: now } }),
    );
    await settle(8);
  };
  const go = async (to: string) => {
    await act(async () => void (await r.router.navigate({ to })));
    await settle(8);
  };
  return { state, call, says, go, channelId };
}

const taken = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "calls.removeAgent").map((c) => c.args[1]);
const shown = (box: string) => [...document.querySelectorAll(`${box} .call-notice p`)].map((e) => e.textContent);
/** What a screen reader is told of them: its place is there before the first words. */
const said = () => document.querySelector('[role="status"][aria-atomic="false"]')?.textContent;

describe("an agent that comes into another agent's direct call", () => {
  test("on the call's page: on its way, there since when, and gone, and one press takes it out", async () => {
    const { state, call, says } = await inCall();
    expect(shown(".call-stage")).toEqual([COMING]);
    expect(said()).toBe(COMING);
    await says([...call.participants.slice(0, 1), atlas(NOW.toISOString())]);
    expect(shown(".call-stage")).toEqual([
      expect.stringMatching(/^Atlas entrou às \d\d:\d\d\. Só vê e ouve o que acontecer a partir daí\.$/),
    ]);
    const button = screen().getByRole("button", { name: "Tirar da chamada" });
    expect(document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent).toContain("Atlas");
    await click(button);
    expect(taken(state)).toEqual([ATLAS_ID]);
    expect(document.querySelector(".call-stage .call-notice")).toBeNull();
    expect(said()).toBe("");
  });

  test("over the conversation: the same line, and it is taken out while still on its way", async () => {
    const { state, go } = await inCall();
    await go(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);
    expect(document.querySelector(".call-stage")).toBeNull();
    expect(shown("")).toEqual([COMING]);
    await click(screen().getByRole("button", { name: "Tirar da chamada" }));
    expect(taken(state)).toEqual([ATLAS_ID]);
    expect(document.querySelector(".call-notice")).toBeNull();
  });

  test("in the small window: the line opens the call, and goes with the agent", async () => {
    const { call, says, go } = await inCall();
    await go(`/org/${ORG_ID}/c/${ENG_ID}`);
    const mini = document.querySelector<HTMLElement>(".call-mini") as HTMLElement;
    const line = within(mini).getByRole("button", { name: "Atlas está entrando." });
    expect(said()).toBe(COMING);
    const height = Number.parseFloat(mini.style.height);
    await says(call.participants.slice(0, 1));
    expect(within(mini).queryByRole("button", { name: "Atlas está entrando." })).toBeNull();
    // The faces kept their room: the window was only as much taller as the line.
    expect(height - Number.parseFloat(mini.style.height)).toBe(24);
    await says(call.participants);
    await click(within(mini).getByRole("button", { name: line.textContent ?? "" }));
    expect(shown(".call-stage")).toEqual([COMING]);
  });

  test("its tile's menu says it isn't of this conversation and takes it out while it comes", async () => {
    const { state } = await inCall();
    const menu = await openMenu("Ações para Atlas");
    expect(menu.textContent).toContain("Não está nesta conversa");
    await click(within(menu).getByRole("menuitem", { name: "Tirar da chamada" }));
    expect(taken(state)).toEqual([ATLAS_ID]);
  });

  test("a guest of the call, and a server that can't promise it, get no line", async () => {
    await inCall({ guest: true });
    expect(document.querySelector(".call-stage")).toBeTruthy();
    expect(shown(".call-stage")).toEqual([]);
    cleanup();
    await inCall({ visits: false });
    expect(document.querySelector(".call-stage")).toBeTruthy();
    expect(shown(".call-stage")).toEqual([]);
  });

  test("the invite list says under each agent from when it sees and hears", async () => {
    await inCall({ came: false });
    await click(screen().getByRole("button", { name: "Convidar" }));
    const row = within(screen().getByRole("dialog")).getByRole("button", { name: /^Atlas/ });
    expect(row.textContent).toContain("Só vê e ouve a partir de quando entrar");
  });
});
