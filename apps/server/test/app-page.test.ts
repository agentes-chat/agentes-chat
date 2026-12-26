import { afterAll, beforeAll, expect, test } from "bun:test";
import { setShownApps } from "@agenteschat/engine";
import { appPage, openingPage } from "../src/http/app-page";

const NAME = "a".repeat(26);
beforeAll(() => setShownApps({ host: "files.example.net", orgs: ["all"] }));
afterAll(() => setShownApps(null));

/** Our page's own script on a page of stand-ins, its clock in the test's hands. `answers`: what `seen` says next. */
async function run(hash: string, kept: Record<string, string> = {}) {
  const page = appPage({ name: NAME, locale: "en", publicUrl: "https://chat.example.com", report: null });
  const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(await page.text())?.[1] as string;
  const w = {
    now: 1_000_000,
    asked: 0,
    answers: [] as unknown[],
    went: [] as string[],
    stripped: false,
    entered: null as null | { ticket: string; secret: string },
    focused: true,
    visible: true,
    moved: [] as string[],
  };
  const element = (id: string) => ({
    id,
    hidden: id === "act",
    inert: true,
    textContent: "Opening…",
    onclick: () => {},
    on: {} as Record<string, () => void>,
    addEventListener(name: string, run: () => void) {
      this.on[name] = run;
    },
    focus() {
      w.moved.push(id);
      document.activeElement = this;
    },
  });
  const [over, say, act, app] = ["over", "say", "act", "app"].map(element) as ReturnType<typeof element>[];
  if (over) over.hidden = false;
  const enter = {
    ticket: { value: "" },
    secret: { value: "" },
    submit() {
      w.entered = { ticket: this.ticket.value, secret: this.secret.value };
    },
  };
  const body = {};
  const document = {
    title: "App",
    body,
    activeElement: body as unknown,
    getElementById: (id: string) => ({ over, say, act, app, enter })[id],
    hasFocus: () => w.focused,
    get visibilityState() {
      return w.visible ? "visible" : "hidden";
    },
    addEventListener() {},
  };
  const storage = (values: Record<string, string>) => ({
    getItem: (key: string) => values[key] ?? null,
    setItem: (key: string, value: string) => void Object.assign(values, { [key]: value }),
    removeItem: (key: string) => void delete values[key],
  });
  let tick = () => {};
  const session: Record<string, string> = kept;
  const ask = async () => {
    w.asked++;
    const next = w.answers.length > 1 ? w.answers.shift() : w.answers[0];
    if (next === null) throw new Error("no network");
    return Response.json(next);
  };
  const globals = {
    document,
    location: { hash, pathname: `/${NAME}`, replace: (to: string) => w.went.push(to) },
    history: { replaceState: () => (w.stripped = true) },
    localStorage: storage({ secret: "her-browser" }),
    sessionStorage: storage(session),
    fetch: ask,
    setInterval: (run: () => void) => (tick = run),
    addEventListener() {},
    Date: { now: () => w.now },
  };
  new Function(...Object.keys(globals), script)(...Object.values(globals));
  await Bun.sleep(5);
  /** Seconds go by, a look each. */
  const seconds = async (n: number) => {
    for (let i = 0; i < n; i++) {
      w.now += 1000;
      tick();
      await Bun.sleep(1);
    }
  };
  const loaded = async () => {
    app?.on.load?.();
    await Bun.sleep(2);
  };
  const shows = () => (over?.hidden ? null : [say?.textContent, act?.hidden ? null : act?.textContent]);
  return { w, app, act, document, session, seconds, loaded, shows };
}

test("with no ticket it goes to the door, with one into the frame, and the ticket leaves the address", async () => {
  const first = await run("");
  expect(first.w.went[0]).toMatch(
    new RegExp(`^https://chat\\.example\\.com/api/app/shown-apps/${NAME}/open\\?h=[A-Za-z0-9_-]{43}$`),
  );
  const back = await run("#a.ticket");
  expect(back.w).toMatchObject({ stripped: true, entered: { ticket: "a.ticket", secret: "her-browser" }, went: [] });
  expect(back.shows()).toEqual(["Opening…", null]);
});

test("what the door says without a ticket", async () => {
  expect((await run("#no")).shows()?.[0]).toStartWith("You can't open this app.");
  expect((await run("#old")).shows()?.[0]).toStartWith("This browser can't show this app.");
  expect((await run("#busy")).shows()).toEqual([expect.stringContaining("isn't available"), "Try again"]);
});

test("it asks every 2 seconds while it opens and every 60 after, only with the person there", async () => {
  const p = await run("#a.ticket");
  p.w.answers = [{ state: "opening", title: "Sales board" }];
  await p.loaded();
  expect(p.w.asked).toBe(1);
  await p.seconds(10);
  expect(p.w.asked).toBe(6);
  p.w.answers = [{ state: "ready", title: "Sales board" }];
  await p.seconds(2);
  expect([p.shows(), p.document.title, p.app?.inert]).toEqual([null, "App: Sales board", false]);
  p.w.asked = 0;
  await p.seconds(59);
  expect(p.w.asked).toBe(0);
  await p.seconds(1);
  expect(p.w.asked).toBe(1);
  // Away in another window, which tells the page nothing, or in another tab.
  for (const away of ["focused", "visible"] as const) {
    p.w[away] = false;
    p.w.asked = 0;
    await p.seconds(5);
    p.w[away] = true;
    // Back before the minute is over, it asks at once.
    await p.seconds(1);
    expect(p.w.asked).toBe(1);
    p.w[away] = false;
    await p.seconds(300);
    expect(p.w.asked).toBe(1);
    p.w[away] = true;
    await p.seconds(1);
    expect(p.w.asked).toBe(2);
  }
});

test("one lost answer changes nothing on screen, and a second says Opening", async () => {
  const p = await run("#a.ticket");
  p.w.answers = [{ state: "ready" }];
  await p.loaded();
  p.w.answers = [null];
  await p.seconds(60);
  expect(p.shows()).toBeNull();
  // The focus leaves the frame before the frame goes inert.
  p.document.activeElement = p.app;
  p.w.moved = [];
  await p.seconds(2);
  expect(p.shows()).toEqual(["Opening…", null]);
  expect(p.w.moved).toEqual(["say"]);
  p.w.answers = [{ state: "ready" }];
  await p.seconds(2);
  expect(p.shows()).toBeNull();
  expect(p.w.moved).toEqual(["say", "app"]);
});

test("a program that didn't start is tried again by a press alone", async () => {
  const p = await run("#a.ticket");
  p.w.answers = [{ state: "failed" }];
  await p.loaded();
  expect(p.shows()).toEqual([expect.stringContaining("didn't start"), "Try again"]);
  p.w.asked = 0;
  await p.seconds(120);
  await p.loaded();
  expect(p.w.asked).toBe(0);
  p.w.answers = [{ state: "ready" }];
  p.act?.onclick();
  await Bun.sleep(2);
  expect([p.w.asked, p.shows()]).toEqual([1, null]);
});

test("a computer that isn't available is asked for again by itself", async () => {
  const p = await run("#a.ticket");
  p.w.answers = [{ state: "unavailable" }, { state: "ready" }];
  await p.loaded();
  expect(p.shows()).toEqual([expect.stringContaining("isn't available"), "Try again"]);
  await p.seconds(60);
  expect(p.shows()).toBeNull();
});

test("not let in: once more through the door, then the browser is too old; after hours, the app is closed", async () => {
  const p = await run("#a.ticket");
  p.w.answers = [{ state: "out" }];
  await p.loaded();
  expect(p.w.went).toHaveLength(1);
  const again = await run("#a.ticket", p.session);
  again.w.answers = [{ state: "out" }];
  await again.loaded();
  expect(again.w.went).toHaveLength(0);
  expect(again.shows()?.[0]).toStartWith("This browser can't show this app.");

  const open = await run("#a.ticket", p.session);
  open.w.answers = [{ state: "ready" }, { state: "out" }];
  await open.loaded();
  expect(open.session.again).toBeUndefined();
  await open.seconds(60);
  expect(open.shows()).toEqual(["This app is closed.", "Open again"]);
  open.act?.onclick();
  await Bun.sleep(5);
  expect(open.w.went).toHaveLength(1);
});

test("the page in the frame asks again only while it is seen", async () => {
  const html = await openingPage("en").text();
  expect(html).toContain('document.visibilityState === "visible" && location.replace(location.href), 2000');
});
