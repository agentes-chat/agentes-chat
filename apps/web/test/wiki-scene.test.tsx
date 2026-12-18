import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { WikiGraph } from "@agenteschat/client";
import { buildWikiScene } from "@agenteschat/client/lib/wiki-scene";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { mountWikiScene, type SceneKind } from "@/wiki-scene";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** A 2D context that takes every call and counts what was drawn (happy-dom has no canvas). */
function fakeContext(drawn: Map<string, number>) {
  const gradient = { addColorStop() {} };
  const target: Record<string, unknown> = {
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    measureText: (text: string) => ({ width: text.length * 6 }),
  };
  return new Proxy(target, {
    get(t, key: string) {
      if (key in t) return t[key];
      return (..._args: unknown[]) => drawn.set(key, (drawn.get(key) ?? 0) + 1);
    },
    set(t, key: string, value) {
      t[key] = value;
      return true;
    },
  });
}

const drawn = new Map<string, number>();
let frames = 0;
const restore: (() => void)[] = [];
beforeEach(() => {
  drawn.clear();
  const ctx = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
    fakeContext(drawn)) as unknown as HTMLCanvasElement["getContext"]);
  const g = globalThis as unknown as Record<string, unknown>;
  const path = g.Path2D;
  g.Path2D = class {
    rect() {}
  };
  restore.push(() => {
    ctx.mockRestore();
    g.Path2D = path;
  });
});

/** A few frames at once, then none: enough to draw, travel and fade, with nothing left running after the test. */
function stepFrames() {
  const g = globalThis as unknown as Record<string, unknown>;
  const raf = g.requestAnimationFrame;
  g.requestAnimationFrame = (cb: (t: number) => void) => {
    if (frames > 0) {
      frames--;
      cb(1000 + (40 - frames) * 50);
    }
    return 1;
  };
  restore.push(() => {
    g.requestAnimationFrame = raf;
  });
}
afterEach(() => {
  for (const f of restore.splice(0)) f();
  cleanup();
});

const FOLDERS = ["Company", "Product", "Support", "Engineering"];
const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const graph = (at: string): WikiGraph => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({
    slug: `p${i}`,
    title: `Page ${i}`,
    folder: i % 9 === 0 ? "" : (FOLDERS[i % FOLDERS.length] ?? ""),
    tags: [],
    updatedAt: "2026-12-15T10:00:00.000Z",
    editorAgentId: i === 4 ? "a1" : null,
  }));
  return {
    nodes,
    edges: nodes.flatMap((n, i) => [
      { from: n.slug, to: `p${i % 4}` },
      { from: n.slug, to: `p${(i + 9) % 60}` },
    ]),
    reads: [{ agentId: "a2", slug: "p7", at }],
  };
};
const agents = [
  { id: "a1", name: "Nora", color: "rose", eyes: "happy", accessory: "headphones" },
  { id: "a2", name: "Atlas", color: "#3366cc" },
];

describe("the wiki's map views", () => {
  beforeEach(stepFrames);
  for (const kind of ["brain", "town", "lines", "shelves"] as SceneKind[]) {
    test(`${kind}: draws a wiki, lights a page and its links, and sends an agent to the page it just opened`, () => {
      const canvas = document.createElement("canvas");
      document.body.append(canvas);
      const focused: (string | null)[] = [];
      frames = 20;
      const scene = buildWikiScene(graph("2026-12-15T11:00:00.000Z"), agents, { otherLabel: "Other", now: NOW });
      const view = mountWikiScene(kind, canvas, scene, {
        reduced: false,
        phone: false,
        onFocus: (s) => focused.push(s),
      });
      expect(drawn.size).toBeGreaterThan(0);
      frames = 20;
      view.setFocus("p1");
      view.setIsolate(1);
      view.setPaused(true);
      view.setPaused(false);
      // Atlas opens another page a minute later: it travels there.
      frames = 40;
      view.setScene(buildWikiScene(graph("2026-12-15T11:01:00.000Z"), agents, { otherLabel: "Other", now: NOW }));
      view.resize();
      // A tap on the canvas focuses what is under it (or nothing) and says so.
      const before = focused.length;
      fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 5, clientY: 5 });
      fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 5, clientY: 5 });
      expect(focused.length).toBe(before + 1);
      const tapped = focused.at(-1);
      expect(tapped === null || scene.pages.some((p) => p.slug === tapped)).toBe(true);
      view.destroy();
      expect((drawn.get("fillRect") ?? 0) + (drawn.get("drawImage") ?? 0)).toBeGreaterThan(0);
    });
  }

  test("an empty wiki, reduced motion and a phone draw without a page", () => {
    const canvas = document.createElement("canvas");
    for (const kind of ["brain", "town", "lines", "shelves"] as SceneKind[]) {
      frames = 5;
      const scene = buildWikiScene({ nodes: [], edges: [] }, [], { otherLabel: "Other", now: NOW });
      mountWikiScene(kind, canvas, scene, { reduced: true, phone: true }).destroy();
    }
    expect(drawn.get("fillRect")).toBeGreaterThan(0);
  });
});

describe("the map's view toggle", () => {
  test("Grafo opens on the brain; the person's choice is kept and comes back next time", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const first = await renderApp(`/org/${ORG_ID}/wiki`, { api });
    await settle(8);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /^Grafo/ })));
    await settle(6);
    const region = screen().getByRole("region", { name: "Grafo" });
    const views = within(region).getByRole("radiogroup", { name: "Vista do mapa" });
    expect(within(views).getByRole("radio", { name: "Cérebro" }).getAttribute("aria-checked")).toBe("true");
    expect(within(region).getByRole("img", { name: /^Cérebro com \d+ páginas$/ })).toBeTruthy();
    await act(async () => fireEvent.click(within(views).getByRole("radio", { name: "Cidade" })));
    await settle(6);
    expect(state.calls.filter((c) => c.method === "orgs.setChatPrefs").map((c) => c.args[1])).toEqual([
      { wikiView: "town" },
    ]);
    expect(within(region).getByRole("img", { name: /^Cidade com/ })).toBeTruthy();
    // The plain graph is one of them, with its filters.
    await act(async () => fireEvent.click(within(views).getByRole("radio", { name: "Grafo" })));
    await settle(6);
    expect(screen().getByRole("img", { name: /^Grafo com/ })).toBeTruthy();
    await act(async () => fireEvent.click(within(views).getByRole("radio", { name: "Estantes" })));
    await settle(4);
    first.unmount?.();
    cleanup();

    // Another visit, the same person: the bookshelves.
    await renderApp(`/org/${ORG_ID}/wiki`, { api: createFakeApi(state) });
    await settle(8);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /^Grafo/ })));
    await settle(6);
    const again = screen().getByRole("radiogroup", { name: "Vista do mapa" });
    expect(within(again).getByRole("radio", { name: "Estantes" }).getAttribute("aria-checked")).toBe("true");
    expect(screen().getByRole("img", { name: /^Estantes com/ })).toBeTruthy();
  });
});

describe("the map in full screen", () => {
  test("the button shows the map alone over the window; views, filters and Esc work there; leaving keeps the filter", async () => {
    const view = await renderApp(`/org/${ORG_ID}/wiki`, { api: createFakeApi(seedState()) });
    // The app's root, as index.html names it: what goes inert under the full screen.
    view.container.id = "root";
    await settle(8);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /^Grafo/ })));
    await settle(6);
    const region = () => screen().getByRole("region", { name: "Grafo" });
    const inApp = () => view.container.contains(region());
    expect(inApp()).toBe(true);

    // From the keys: the button keeps the focus as the map moves over the window.
    const enter = within(region()).getByRole("button", { name: "Tela cheia" });
    enter.focus();
    await act(async () => fireEvent.click(enter));
    // Over everything, the rest of the app out of reach: no sidebar, no wiki navigation in sight of the keys.
    expect(inApp()).toBe(false);
    expect(region().closest(".window-focus")?.hasAttribute("data-on")).toBe(true);
    expect(view.container.inert).toBe(true);
    expect(within(region()).queryByText(/Cada ponto é uma página/)).toBeNull();
    const exit = within(region()).getByRole("button", { name: "Sair da tela cheia" });
    expect(exit.getAttribute("aria-pressed")).toBe("true");
    expect(exit).toBe(enter);
    expect(document.activeElement).toBe(exit);

    // Another view stays in full screen; the plain graph's filter works there.
    await act(async () => fireEvent.click(within(region()).getByRole("radio", { name: "Grafo" })));
    await settle(6);
    expect(inApp()).toBe(false);
    const filter = () => within(region()).getByRole("radiogroup", { name: "Filtrar o grafo" });
    await act(async () => fireEvent.click(within(filter()).getByRole("radio", { name: "Processos" })));

    // The button leaves: the page as it was, the filter still picked.
    await act(async () => fireEvent.click(within(region()).getByRole("button", { name: "Sair da tela cheia" })));
    expect(inApp()).toBe(true);
    expect(view.container.inert).toBe(false);
    expect(within(filter()).getByRole("radio", { name: "Processos" }).getAttribute("aria-checked")).toBe("true");
    expect(region().textContent).toContain("Cada ponto é uma página");

    // Esc leaves too.
    await act(async () => fireEvent.click(within(region()).getByRole("button", { name: "Tela cheia" })));
    expect(inApp()).toBe(false);
    await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
    expect(inApp()).toBe(true);
    expect(view.container.inert).toBe(false);
  });
});
