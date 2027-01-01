import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { domWindow, setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { CLOUD_SERVER } from "@agenteschat/client/lib/server";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

/** Ctrl+Tab and ⌘` in the desktop app: the next workspace, of any server it is signed in to (ADR 0154). */

const OWN = "https://agentes.exemplo.com.br";
const BETA_ID = "00000000-0000-4000-8000-0000000000b2";
const NEXT = { key: "Tab", code: "Tab", ctrlKey: true };
const BACKQUOTE = { key: "`", code: "Backquote", metaKey: true };

type App = {
  __agentesDesktop?: unknown;
  __TAURI_INTERNALS__?: unknown;
  __agentesMenu?: (action: string) => void;
};
const app = () => window as App;
let home: string | undefined;

/** Acme and Beta on agentes.chat, open at Acme in the app, which reads Oficina on another server; what the page asks of it. */
async function inTheApp({ platform = "mac", desktop = true, beta = true, others = true } = {}) {
  home ??= domWindow().location.href;
  domWindow().happyDOM.setURL(CLOUD_SERVER);
  const asked: Record<string, unknown>[] = [];
  if (desktop) {
    app().__agentesDesktop = { version: "0.6.0", workspaces: true, platform };
    app().__TAURI_INTERNALS__ = {
      invoke: async (_cmd: string, args?: { request?: Record<string, unknown> }) => {
        const request = args?.request;
        if (request?.kind === "openWorkspace") asked.push(request);
        if (request?.kind !== "workspaces") return {};
        const orgs = [{ id: "oficina", name: "Oficina", logo: null, unread: 0, waiting: 0 }];
        return { servers: others ? [{ server: OWN, signedIn: true, orgs }] : [] };
      },
    };
  }
  const state = seedState();
  if (!state.me) throw new Error("signed in");
  state.me.organizations = [
    { id: ORG_ID, name: "Acme", role: "owner" },
    ...(beta ? [{ id: BETA_ID, name: "Beta", role: "member" as const }] : []),
  ];
  const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(8);
  return { asked, at: () => router.state.location.pathname.split("/")[2] };
}

/** Whether the page took the key (its default prevented). */
async function press(init: KeyboardEventInit, on: Element = document.body) {
  let taken = false;
  await act(async () => {
    taken = !fireEvent.keyDown(on, init);
  });
  await settle(6);
  return taken;
}
const menu = async (action: string) => {
  await act(async () => app().__agentesMenu?.(action));
  await settle(6);
};

afterEach(() => {
  cleanup();
  delete app().__agentesDesktop;
  delete app().__TAURI_INTERNALS__;
  if (home) domWindow().happyDOM.setURL(home);
});

describe("the next and the previous workspace", () => {
  for (const [name, next] of [
    ["Ctrl+Tab", NEXT],
    ["⌘`", BACKQUOTE],
    // The same place on a Korean layout.
    ["⌘₩", { ...BACKQUOTE, key: "₩" }],
  ] as const) {
    test(`${name}: this server's next one here, then the other server's in the app; with Shift, the other way`, async () => {
      const { asked, at } = await inTheApp();
      expect(await press(next)).toBe(true);
      expect(at()).toBe(BETA_ID);
      expect(asked).toEqual([]);
      await press({ ...next, shiftKey: true });
      expect(at()).toBe(ORG_ID);
      expect(asked).toEqual([]);
      await press({ ...next, shiftKey: true });
      expect(asked).toEqual([{ kind: "openWorkspace", server: OWN, orgId: "oficina" }]);
      expect(at()).toBe(ORG_ID);
    });
  }

  test("the menu bar's items do the same, and one press never counts twice when the page and the menu both get it", async () => {
    const { asked, at } = await inTheApp();
    await menu("nextWorkspace");
    expect(at()).toBe(BETA_ID);
    await menu("prevWorkspace");
    expect(at()).toBe(ORG_ID);
    await act(async () => {
      fireEvent.keyDown(document.body, NEXT);
      app().__agentesMenu?.("nextWorkspace");
    });
    await settle(6);
    expect(at()).toBe(BETA_ID);
    expect(asked).toEqual([]);
  });

  test("the menu's echo is dropped too once the page already shows the next workspace", async () => {
    const { asked, at } = await inTheApp();
    const pressed = performance.now();
    await press(NEXT);
    expect(at()).toBe(BETA_ID);
    // The echo comes 30 ms after the press, however long the page took here.
    const clock = spyOn(performance, "now").mockImplementation(() => pressed + 30);
    app().__agentesMenu?.("nextWorkspace");
    clock.mockRestore();
    await settle(6);
    expect(at()).toBe(BETA_ID);
    expect(asked).toEqual([]);
  });

  test("two quick presses pass a workspace by, and holding the key goes on by one", async () => {
    const { asked, at } = await inTheApp();
    await act(async () => {
      fireEvent.keyDown(document.body, NEXT);
      fireEvent.keyDown(document.body, { ...NEXT, repeat: true });
    });
    await settle(6);
    expect(at()).toBe(BETA_ID);
    await press({ ...NEXT, shiftKey: true });
    expect(at()).toBe(ORG_ID);
    await press({ ...NEXT, shiftKey: true });
    await press({ ...NEXT, shiftKey: true });
    // Past Oficina, whose page was still on its way, to Beta.
    expect(asked).toHaveLength(1);
    expect(at()).toBe(BETA_ID);
  });

  test("it works while typing, and a screen the person controls keeps its own Ctrl+Tab", async () => {
    const { at } = await inTheApp();
    const screenKeys = document.createElement("div");
    screenKeys.className = "dsk-keys";
    document.body.append(screenKeys);
    expect(await press(NEXT, screenKeys)).toBe(false);
    screenKeys.remove();
    expect(at()).toBe(ORG_ID);
    const field = document.querySelector('[contenteditable="true"], textarea');
    if (!field) throw new Error("the composer");
    await press(NEXT, field);
    expect(at()).toBe(BETA_ID);
  });

  test("on Windows and Linux Ctrl+Tab alone; in a browser neither, whose own keys these are", async () => {
    const windows = await inTheApp({ platform: "windows" });
    expect(await press(BACKQUOTE)).toBe(false);
    expect(windows.at()).toBe(ORG_ID);
    await press(NEXT);
    expect(windows.at()).toBe(BETA_ID);
    cleanup();
    delete app().__agentesDesktop;
    delete app().__TAURI_INTERNALS__;
    const browser = await inTheApp({ desktop: false });
    expect(await press(NEXT)).toBe(false);
    expect(await press(BACKQUOTE)).toBe(false);
    expect(browser.at()).toBe(ORG_ID);
  });

  test("with one workspace it stays where it is", async () => {
    const { asked, at } = await inTheApp({ beta: false, others: false });
    await press(NEXT);
    expect(at()).toBe(ORG_ID);
    expect(asked).toEqual([]);
  });
});
