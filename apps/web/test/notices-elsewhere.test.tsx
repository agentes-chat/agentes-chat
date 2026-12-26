import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ISLAND_LIFE_MS } from "@agenteschat/client/lib/island";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { island } from "@/lib/island";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

/** What reaches me in a workspace of mine that isn't on screen (ADR 0071). */

const NORTH = "00000000-0000-4000-8000-0000000000bb";
const NOTICE = "00000000-0000-4000-8000-0000000000c1";
const win = () => window as { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
let asked: { kind: string; title?: string; body?: string; path?: string; ring?: boolean }[] = [];
let played: SoundName[] = [];

beforeEach(() => {
  asked = [];
  played = [];
  setSoundPlayer((name) => played.push(name));
  win().__agentesDesktop = { version: "9.9.9", platform: "mac" };
  win().__TAURI_INTERNALS__ = {
    invoke: async (command: string, { request }: { request: { kind: string } }) => {
      if (command === "this_mac") asked.push(request);
      return {};
    },
  };
});
afterEach(async () => {
  cleanup();
  island.clear();
  setSoundPlayer(null);
  await settle();
  delete win().__agentesDesktop;
  delete win().__TAURI_INTERNALS__;
});
const notified = () => asked.filter((r) => r.kind === "notify");

const notice = (more: object = {}) => ({
  type: "notice.elsewhere",
  orgId: NORTH,
  orgName: "Northwind",
  notificationId: NOTICE,
  at: "2026-12-26T10:00:00.000Z",
  kind: "approval",
  waiting: true,
  title: "Atlas pede sua aprovação",
  body: "Publicar a página de preços",
  ...more,
});

async function open() {
  const state = seedState();
  state.me?.organizations.push({ id: NORTH, name: "Northwind", role: "member", showActivity: true });
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
  await act(async () => socket.open());
  const says = async (event: object) => {
    await act(async () => socket.push({ type: "event", scope: "user", event }));
    await settle(4);
  };
  return { r, says };
}

test("the desktop app notifies it once, named after its workspace, and its click opens it there", async () => {
  const { says } = await open();
  await says(notice());
  await says(notice());
  expect(notified()).toEqual([
    {
      kind: "notify",
      title: "Atlas pede sua aprovação · Northwind",
      body: "Publicar a página de preços",
      path: `/org/${NORTH}/notifications?open=${NOTICE}`,
    },
  ]);
  expect(played).toEqual(["attention"]);
  // Said again later, a reminder is news.
  await says(notice({ at: "2026-12-27T10:00:00.000Z" }));
  expect(notified()).toHaveLength(2);
});

test("a long workspace name leaves room for what happened, within what the app takes", async () => {
  const { says } = await open();
  await says(notice({ orgName: "N".repeat(60), title: "T".repeat(80), body: "b".repeat(300) }));
  const [one] = notified();
  expect(one?.title?.length).toBeLessThanOrEqual(80);
  expect(one?.title).toMatch(/^T{30,}… · N{30,}…$/);
  expect(one?.body?.length).toBeLessThanOrEqual(180);
});

test("this workspace's own is told by its own event alone", async () => {
  const { says } = await open();
  await says(notice({ orgId: ORG_ID }));
  expect(notified()).toEqual([]);
  expect(island.get().items).toEqual([]);
  expect(played).toEqual([]);
});

test("on screen it says what and where, and opens it in its workspace", async () => {
  const { r, says } = await open();
  await says(notice());
  const pill = document.querySelector(".ni__pill") as HTMLElement;
  expect(pill.textContent).toBe("Atlas pede sua aprovação · Northwind");
  await act(async () => fireEvent.click(pill));
  await settle(3);
  const row = document.querySelector(".ni__item") as HTMLElement;
  expect(row.textContent).toContain("Northwind");
  expect(row.textContent).toContain("Publicar a página de preços");
  expect(within(row).queryByRole("button", { name: "Responder" })).toBeNull();
  await act(async () => fireEvent.click(within(row).getByRole("button", { name: "Abrir" })));
  await settle(3);
  expect(r.router.state.location.pathname).toStartWith(`/org/${NORTH}/`);
  expect(island.get().items).toEqual([]);
});

test("left alone it goes when its time is up: nobody tells this app that it was settled there", async () => {
  const { says } = await open();
  await says(notice());
  expect(island.get().items).toHaveLength(1);
  await act(async () => island.tick(ISLAND_LIFE_MS));
  expect(island.get().items).toEqual([]);
});

test("a call ringing there calls from the app's icon too, as one of this workspace does", async () => {
  const { says } = await open();
  await says({
    type: "call.ring",
    ringId: NOTICE,
    callId: "call-north",
    orgId: NORTH,
    orgName: "Northwind",
    kind: "dm",
    from: { kind: "person", id: "u-noor", name: "Noor", image: null },
    endsAt: new Date(Date.now() + 40_000).toISOString(),
  });
  expect(notified()).toEqual([
    {
      kind: "notify",
      title: "Noor está ligando · Northwind",
      body: "Chamada de voz",
      path: `/org/${NORTH}/notifications?open=${NOTICE}`,
      ring: true,
    },
  ]);
});
