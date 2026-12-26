import { afterAll, beforeAll, expect, test } from "bun:test";
import { setShownApps } from "@agenteschat/engine";
import { appPage, openingPage, unsentPage } from "../src/http/app-page";

const NAME = "a".repeat(26);
const TICKET = `a-b_c.${"d".repeat(43)}`;
beforeAll(() => setShownApps({ host: "files.example.net", orgs: ["all"] }));
afterAll(() => setShownApps(null));

/** Our page's own script on a page of stand-ins, its clock in the test's hands. `answers`: what `seen` says next. */
async function run(hash: string, kept: Record<string, string> = {}) {
  const page = appPage({ name: NAME, locale: "en", publicUrl: "https://chat.example.com", report: null });
  const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(await page.text())?.[1] as string;
  const w = {
    now: 1_000_000,
    asked: 0,
    askedAt: "",
    answers: [] as unknown[],
    went: [] as string[],
    stripped: false,
    entered: null as null | { ticket: string; secret: string },
    gaveUpAfter: 0,
    focused: true,
    visible: true,
    moved: [] as string[],
  };
  const element = (id: string) => ({
    id,
    hidden: id === "act",
    inert: true,
    contentDocument: null as unknown,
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
    gone: false,
    remove() {
      this.gone = true;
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
  const ask = async (address: string) => {
    w.asked++;
    w.askedAt = address;
    const next = w.answers.length > 1 ? w.answers.shift() : w.answers[0];
    if (next === null) throw new Error("no network");
    if (next === "silence") throw new DOMException("no answer in time", "TimeoutError");
    if (next === 503) return Response.json({ state: "later" }, { status: 503 });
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
    AbortSignal: {
      timeout(ms: number) {
        w.gaveUpAfter = ms;
      },
    },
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
  const back = await run(`#${TICKET}`);
  expect(back.w).toMatchObject({ stripped: true, entered: { ticket: TICKET, secret: "her-browser" }, went: [] });
  expect(back.shows()).toEqual(["Opening…", null]);
});

test("a link to a part of a page opens the app as the link alone does", async () => {
  for (const part of ["#section", "#v1.2", "#a/b?c=d", `#${TICKET}x`]) {
    const p = await run(part);
    expect([p.w.went.length, p.w.stripped, p.w.entered]).toEqual([1, true, null]);
  }
});

test("it asks nothing before the frame was let in, however long that takes, but not for ever", async () => {
  const p = await run(`#${TICKET}`);
  p.w.answers = [{ state: "out" }];
  await p.seconds(19);
  // The empty frame's own load, told late.
  if (p.app) p.app.contentDocument = {};
  await p.loaded();
  expect([p.w.asked, p.shows()]).toEqual([0, ["Opening…", null]]);
  if (p.app) p.app.contentDocument = null;
  p.w.answers = [{ state: "ready" }];
  await p.loaded();
  expect([p.w.asked, p.shows(), p.w.went]).toEqual([1, null, []]);

  const none = await run(`#${TICKET}`);
  none.w.answers = [{ state: "out" }];
  await none.seconds(21);
  expect(none.w.went).toHaveLength(1);
  // On its way there, it asks nothing more.
  await none.seconds(30);
  expect([none.w.asked, none.w.went.length]).toEqual([1, 1]);
});

test("what the frame loaded while no server answered is loaded again, through the door", async () => {
  const p = await run(`#${TICKET}`);
  p.w.answers = [{ state: "ready" }];
  await p.loaded();
  // A link pressed in the app during a restart: an empty answer, which only the browser sees.
  p.w.answers = [null];
  await p.loaded();
  await p.seconds(4);
  expect([p.shows(), p.w.went]).toEqual([["Opening…", null], []]);
  p.w.answers = [{ state: "ready" }];
  await p.seconds(2);
  expect([p.shows(), p.w.went.length]).toEqual([["Opening…", null], 1]);

  // It stays where the server answered but couldn't tell, or was only slow: what the frame holds came whole.
  for (const missed of [503, "silence"]) {
    const q = await run(`#${TICKET}`);
    q.w.answers = [missed];
    await q.loaded();
    q.w.answers = [{ state: "ready" }];
    await q.seconds(2);
    expect([q.shows(), q.w.went, q.w.gaveUpAfter]).toEqual([null, [], 10_000]);
  }
});

test("what the door says without a ticket", async () => {
  const no = await run("#no");
  expect(no.shows()?.[0]).toStartWith("You can't open this app.");
  // What the app kept goes with this answer, if it ended. Then nothing more is asked.
  await no.seconds(120);
  expect([no.w.asked, no.w.askedAt]).toEqual([1, `https://${NAME}.files.example.net/.agentes/seen?refused`]);
  expect((await run("#old")).shows()?.[0]).toStartWith("This browser can't show this app.");
  const busy = await run("#busy");
  expect(busy.shows()).toEqual(["Too many tries. Try again later.", "Try again"]);
  busy.act?.onclick();
  await Bun.sleep(5);
  expect(busy.w.went).toHaveLength(1);
});

test("it asks every 2 seconds while it opens and every 60 after, only with the person there", async () => {
  const p = await run(`#${TICKET}`);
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
  const p = await run(`#${TICKET}`);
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

test("what waits for a press asks nothing more, so the app goes with its frame, and the press takes the door", async () => {
  const says: [string, string[]][] = [
    ["failed", [expect.stringContaining("didn't start"), "Try again"]],
    ["closed", ["This app is closed.", "Open again"]],
  ];
  for (const [state, words] of says) {
    const p = await run(`#${TICKET}`);
    p.w.answers = [{ state: "ready" }, { state }];
    await p.loaded();
    expect(p.app?.gone).toBe(false);
    await p.seconds(60);
    expect([p.shows(), p.app?.gone]).toEqual([words, true]);
    p.w.asked = 0;
    await p.seconds(120);
    expect([p.w.asked, p.w.went.length]).toEqual([0, 0]);
    p.act?.onclick();
    await Bun.sleep(5);
    expect([p.w.asked, p.w.went]).toEqual([
      0,
      [expect.stringContaining(`https://chat.example.com/api/app/shown-apps/${NAME}/open?h=`)],
    ]);
  }
});

test("a computer that isn't available is asked for again by itself", async () => {
  const p = await run(`#${TICKET}`);
  p.w.answers = [{ state: "unavailable" }, { state: "ready" }];
  await p.loaded();
  expect(p.shows()).toEqual([expect.stringContaining("isn't available"), "Try again"]);
  await p.seconds(60);
  expect(p.shows()).toBeNull();
});

test("not let in: once more through the door, then the browser is too old; after hours, the app is closed", async () => {
  const p = await run(`#${TICKET}`);
  p.w.answers = [{ state: "out" }];
  await p.loaded();
  expect(p.w.went).toHaveLength(1);
  const again = await run(`#${TICKET}`, p.session);
  again.w.answers = [{ state: "out" }];
  await again.loaded();
  expect(again.w.went).toHaveLength(0);
  expect(again.shows()?.[0]).toStartWith("This browser can't show this app.");
  // The frame may hold the app all the same, where only our question found no cookie.
  expect(again.app?.gone).toBe(true);

  const open = await run(`#${TICKET}`, p.session);
  open.w.answers = [{ state: "ready" }, { state: "out" }];
  await open.loaded();
  expect(open.session.again).toBeUndefined();
  expect(open.app?.gone).toBe(false);
  open.document.activeElement = open.app;
  await open.seconds(60);
  expect(open.shows()).toEqual(["This app is closed.", "Open again"]);
  // The app goes with its frame, after the focus left it: covered, it would run on.
  expect([open.app?.gone, open.document.activeElement]).toEqual([true, expect.objectContaining({ id: "say" })]);
  open.act?.onclick();
  await Bun.sleep(5);
  expect(open.w.went).toHaveLength(1);
});

test("an app that ended is taken out of the page, and every refusal has the same way out", async () => {
  const p = await run(`#${TICKET}`);
  p.w.answers = [{ state: "ready" }, { state: "ended" }];
  await p.loaded();
  await p.seconds(60);
  expect(p.shows()).toEqual([expect.stringContaining("can't open this app"), "Add another account"]);
  expect(p.app?.gone).toBe(true);
  const refused = await run("#no");
  expect(refused.shows()).toEqual(p.shows());
  for (const { w, act } of [p, refused]) {
    act?.onclick();
    await Bun.sleep(5);
    const to = new URL(w.went[0] as string);
    expect([to.origin, to.pathname, to.searchParams.get("add")]).toEqual(["https://chat.example.com", "/login", "1"]);
    expect(to.searchParams.get("redirect")).toMatch(
      new RegExp(`^/api/app/shown-apps/${NAME}/open\\?h=[A-Za-z0-9_-]{43}$`),
    );
  }
});

test("in the frame, our page asks again once, when it is seen, and a lost form is one press back", async () => {
  /** Runs the page's script: its timer's tick, its button, and how often it loaded itself again. */
  const play = async (page: Response) => {
    const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(await page.text())?.[1] as string;
    const p = { visibilityState: "hidden", loads: 0, backs: 0, tick: () => {}, button: { onclick: () => {} } };
    const globals = {
      document: {
        get visibilityState() {
          return p.visibilityState;
        },
        querySelector: () => p.button,
      },
      location: { reload: () => p.loads++ },
      history: { back: () => p.backs++ },
      setInterval: (run: () => void) => {
        p.tick = run;
      },
      clearInterval: () => {
        p.tick = () => {};
      },
    };
    new Function(...Object.keys(globals), script)(...Object.values(globals));
    return p;
  };
  const opening = await play(openingPage("en", 503));
  opening.tick();
  expect(opening.loads).toBe(0);
  opening.visibilityState = "visible";
  for (let i = 0; i < 5; i++) opening.tick();
  expect(opening.loads).toBe(1);

  const unsent = await play(unsentPage("en", 503, "shownApp.unavailable"));
  unsent.button.onclick();
  expect([unsent.loads, unsent.backs]).toEqual([0, 1]);
});
