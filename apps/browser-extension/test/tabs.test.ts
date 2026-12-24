import { afterEach, expect, test } from "bun:test";
import { type BrowserAnswer, type BrowserOffer, PlanFeed } from "@agenteschat/adapters/browser-device";
import type { PageTask } from "../src/page";
import type { TabIndicators } from "../src/tab-indicators";
import { Tabs } from "../src/tabs";

const server = "https://app.example.com";
const agent = { id: "agent-1", name: "Dev" };
const page = "https://shop.example.com/orders";
type FakeTab = { id: number; windowId: number; active: boolean; status: string; url: string; incognito: boolean };

/** Records every call that could take the front from the person: activating a tab or focusing a window. */
function fakeChrome(tab: FakeTab, onPage: (task: PageTask) => object | Promise<object> = () => ({ text: "Orders" })) {
  const tabs = new Map([[tab.id, tab]]);
  const fronted: unknown[] = [];
  const created: chrome.tabs.CreateProperties[] = [];
  const listeners = { addListener: () => {}, removeListener: () => {} };
  (globalThis as { chrome?: unknown }).chrome = {
    tabs: {
      get: async (id: number) => ({ ...tabs.get(id) }),
      create: async (props: chrome.tabs.CreateProperties) => {
        created.push(props);
        const opened = { ...tab, id: 2, active: !!props.active, url: props.url ?? "" };
        tabs.set(2, opened);
        return opened;
      },
      update: async (...args: unknown[]) => fronted.push(["tab", ...args]),
      captureVisibleTab: async () => "data:image/jpeg;base64,/9j/AAAA",
      onActivated: listeners,
      onUpdated: listeners,
    },
    windows: { update: async (...args: unknown[]) => fronted.push(["window", ...args]) },
    scripting: {
      executeScript: async ({ target, args }: { target: { tabId: number }; args?: [PageTask] }) => [
        {
          frameId: 0,
          documentId: `doc-${target.tabId}`,
          result: { ok: true, ...(args ? await onPage(args[0]) : { text: "Orders" }) },
        },
      ],
    },
    storage: { local: { get: async () => ({}), set: async () => {} } },
    permissions: { contains: async () => true },
    i18n: { getMessage: () => "Take over" },
  };
  return { fronted, created, tabs };
}

(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};
afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
});

const indicators = { show: async () => {}, clear: async () => {} } as unknown as TabIndicators;
async function run(
  tabs: Tabs,
  command: BrowserOffer["command"],
  feed?: PlanFeed,
  tell?: (answer: BrowserAnswer) => void,
) {
  return tabs.run({
    offer: {
      id: "call-1",
      run: "run-1",
      agentId: agent.id,
      agentName: agent.name,
      expiresAt: Date.now() + 60_000,
      command,
      domains: null,
    },
    agent,
    approve: async () => false,
    begin: async () => ({ domains: null }),
    active: () => true,
    feed,
    tell,
  });
}

test("a screenshot of a background tab is refused and never brings the tab or its window forward", async () => {
  const { fronted } = fakeChrome({
    id: 1,
    windowId: 9,
    active: false,
    status: "complete",
    url: page,
    incognito: false,
  });
  const tabs = new Tabs(server, indicators, () => {});
  const [grant] = await tabs.share(1, "https://shop.example.com", [agent], () => true);
  const outcome = await run(tabs, { action: "screenshot", tab: grant?.handle ?? "" });
  expect(outcome.answer.ok).toBe(false);
  expect(outcome.answer.text).toContain("Use read");
  expect(fronted).toEqual([]);
});

test("a tab already in front in its window is captured without focusing that window", async () => {
  const { fronted } = fakeChrome({ id: 1, windowId: 9, active: true, status: "complete", url: page, incognito: false });
  const tabs = new Tabs(server, indicators, () => {});
  const [grant] = await tabs.share(1, "https://shop.example.com", [agent], () => true);
  const outcome = await run(tabs, { action: "screenshot", tab: grant?.handle ?? "" });
  expect(outcome.answer).toMatchObject({ ok: true, image: "/9j/AAAA" });
  expect(fronted).toEqual([]);
});

test("the agent opens a site in a background tab", async () => {
  const { fronted, created } = fakeChrome({
    id: 1,
    windowId: 9,
    active: true,
    status: "complete",
    url: page,
    incognito: false,
  });
  const tabs = new Tabs(server, indicators, () => {});
  const outcome = await run(tabs, { action: "open", url: "https://shop.example.com/new" });
  expect(outcome.answer.ok).toBe(true);
  expect(created).toEqual([{ url: "https://shop.example.com/new", active: false }]);
  expect(fronted).toEqual([]);
});

test("a row of steps takes the page one visit for as many as it gets done, and each is answered once", async () => {
  const visits: string[] = [];
  /** Two behind the first are as many as this page does in a visit, and one of them has no effect. */
  const onPage = (task: PageTask) => {
    if (task.kind !== "do") return { text: "" };
    const next = task.next ?? [];
    visits.push([task.on, ...next.map(({ on }) => on)].join());
    const also = next.slice(0, 2).map(({ on }) => {
      return on === "A3"
        ? { text: `Clicked “${on}” twice, and it stays off.`, stuck: true }
        : { text: `Clicked “${on}”.` };
    });
    return { text: `Clicked “${task.on}”.`, also };
  };
  fakeChrome({ id: 1, windowId: 9, active: true, status: "complete", url: page, incognito: false }, onPage);
  const tabs = new Tabs(server, indicators, () => {});
  await tabs.share(1, "https://shop.example.com", [agent], () => true);
  const steps = ["A1", "A2", "A3", "A4", "Send", "A5"].map((on) => {
    return { action: "click" as const, on, ...(on === "Send" ? { risk: "disclosure" as const } : {}) };
  });
  const { answer } = await run(tabs, { action: "plan", steps }, new PlanFeed(steps));
  // What a person may have to decide on is never done behind another step.
  expect(visits).toEqual(["A1,A2,A3,A4", "A4", "Send,A5"]);
  expect(answer.text).toStartWith("Clicked “A3” twice, and it stays off.\nClicked “A{1,2,4}”, “Send”, “A5”.");
});

test("a click its agent was told is still being done is done once, though its next call names it again", async () => {
  const clicked: (string | undefined)[] = [];
  const onPage = async (task: PageTask) => {
    if (task.kind === "ahead") return { text: "", first: -1 };
    // The hands go on while the page is read for that answer.
    if (task.kind === "read") await Bun.sleep(150);
    if (task.kind !== "do") return { text: "" };
    await Bun.sleep(80);
    clicked.push(task.on);
    return { text: `Clicked “${task.on}”.` };
  };
  fakeChrome({ id: 1, windowId: 9, active: true, status: "complete", url: page, incognito: false }, onPage);
  const tabs = new Tabs(server, indicators, () => {});
  await tabs.share(1, "https://shop.example.com", [agent], () => true);
  const click = (names: string[], tell?: (answer: BrowserAnswer) => void) => {
    const steps = names.map((on) => ({ action: "click" as const, on }));
    return run(tabs, { action: "plan", steps }, new PlanFeed(steps), tell);
  };
  const told = Promise.withResolvers<BrowserAnswer>();
  const first = click(["A1", "A2", "A3", "A4", "A5"], told.resolve);
  const [, left = ""] = /nothing in the way: click A\{(\d)/.exec((await told.promise).text) ?? [];
  expect(clicked.length).toBeGreaterThanOrEqual(Number(left));
  const named = ["A1", "A2", "A3", "A4", "A5"].slice(Number(left) - 1);
  const again = await click([...named, "B1"]);
  await first;
  expect(clicked).toEqual(["A1", "A2", "A3", "A4", "A5", "B1"]);
  // It hears that, for the case it wanted them off again.
  expect(again.answer.text).toMatch(/^“A.*” was done by the lines .* isn't clicked twice\.\nClicked “B1”\./);
  // One call later it means it.
  await click(["A5"]);
  expect(clicked.at(-1)).toBe("A5");
});

test("what an agent does first comes after the settings that are done while it thinks", async () => {
  const did: (string | undefined)[] = [];
  const onPage = async (task: PageTask) => {
    if (task.kind !== "do") return { text: "" };
    await Bun.sleep(60);
    did.push(task.on);
    return { text: `Did “${task.on}”.` };
  };
  fakeChrome({ id: 1, windowId: 9, active: true, status: "complete", url: page, incognito: false }, onPage);
  const tabs = new Tabs(server, indicators, () => {});
  await tabs.share(1, "https://shop.example.com", [agent], () => true);
  const told: BrowserAnswer[] = [];
  const settings = ["Key", "Scale"].map((on) => ({ action: "set" as const, on, text: "C" }));
  const plan = { action: "plan" as const, steps: settings, meanwhile: true };
  const opening = run(tabs, plan, new PlanFeed(settings), (answer) => told.push(answer));
  expect(told).toEqual([{ ok: true, text: "", going: true }]);
  const click = [{ action: "click" as const, on: "C4" }];
  await run(tabs, { action: "plan", steps: click }, new PlanFeed(click));
  expect(did).toEqual(["Key", "Scale", "C4"]);
  expect((await opening).answer).toEqual({ ok: true, text: "" });
});
