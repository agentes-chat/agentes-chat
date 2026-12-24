/** Temporary: the scroll and rest steps of shifts.ts again and again, and what Chrome is doing when one hangs. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestServer } from "../../apps/server/test/harness";
import { seed } from "../../apps/server/test/shifts-seed";
import { findChrome, launch } from "./check";
import { openTab, resting, SIZES, scrolling, visited } from "./shifts";

const { SIZE = "phone", MODE = "full", CPU_RATE = "1" } = process.env;
const BROWSERS = Number(process.env.BROWSERS ?? 1);
const UNTIL = Date.now() + Number(process.env.MINUTES ?? 8) * 60_000;
const APP = "http://localhost:3999";
type Browser = Awaited<ReturnType<typeof launch>>;
type Tab = Awaited<ReturnType<typeof openTab>>;

const within = <T>(ms: number, work: Promise<T>) =>
  Promise.race([work.catch((e: Error) => `failed: ${e.message}`), Bun.sleep(ms).then(() => "no answer" as const)]);

/** Chrome's processes and threads: state, CPU so far, what each waits in. */
function threads(browser: Browser) {
  const out = Bun.spawnSync([
    "ps",
    "-eLo",
    "pid,tid,ppid,stat,cputimes,wchan:28,comm,args",
    "--cols",
    "210",
  ]).stdout.toString();
  return out
    .split("\n")
    .filter((l) => /chrome/.test(l) && !/crashpad/.test(l) && (l.includes(`shifts-repeat`) || l.includes("--type=")))
    .map((l) => l.slice(0, 120))
    .join("\n")
    .concat(`\n(browser ${browser.pid})`);
}

const FRAMES =
  "new Promise((ok) => { let n = 0; const f = () => { n += 1; requestAnimationFrame(f); }; requestAnimationFrame(f); setTimeout(() => ok(n), 1500); })";

/** Chrome's own trace of 2 s: which frame steps still ran, by process. */
async function traced(browser: Browser) {
  const events: { name: string; ph: string; pid: number; tid: number; args?: Record<string, unknown> }[] = [];
  browser.on("Tracing.dataCollected", (p) => events.push(...(p.value as typeof events)));
  const complete = new Promise<void>((ok) => browser.on("Tracing.tracingComplete", () => ok()));
  await browser.send("Tracing.start", {
    traceConfig: {
      includedCategories: [
        "cc",
        "viz",
        "gpu",
        "benchmark",
        "blink",
        "disabled-by-default-cc.debug.scheduler",
        "disabled-by-default-viz.surface_lifetime",
        "__metadata",
      ],
      excludedCategories: ["*"],
    },
  });
  await Bun.sleep(2000);
  await browser.send("Tracing.end");
  await complete;
  const names = new Map(events.filter((e) => e.name === "process_name").map((e) => [e.pid, String(e.args?.name)]));
  const counts = new Map<string, number>();
  for (const e of events)
    if (e.ph !== "M" && e.ph !== "E") {
      const key = `${names.get(e.pid) ?? e.pid} ${e.pid}: ${e.name}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  const states = events.filter((e) => /Scheduler/.test(e.name) && e.args && Object.keys(e.args).length);
  return [
    `${events.length} trace events`,
    ...[...counts]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 60)
      .map(([k, n]) => `  ${n}x ${k}`),
    ...states.slice(-3).map((e) => `  ${e.name} ${JSON.stringify(e.args).slice(0, 3000)}`),
  ].join("\n");
}

async function probe(browser: Browser, tab: Tab, why: string) {
  const say = (what: string, got: unknown) => console.log(`PROBE ${why} | ${what}: ${got}`);
  say("threads", `\n${threads(browser)}`);
  say("again", await within(15_000, tab.stuck()));
  say(
    "metrics",
    JSON.stringify(
      await within(
        4000,
        tab.send("Performance.enable").then(() => tab.send("Performance.getMetrics")),
      ),
    ),
  );
  say("trace", await within(15_000, traced(browser)));
  const shot = await within(5000, tab.send<{ data: string }>("Page.captureScreenshot", { format: "png" }));
  say("screenshot", typeof shot === "string" ? shot : `${shot.data.length} bytes`);
  say("frames after it", await within(4000, tab.run<number>(FRAMES)));
  say("bringToFront", JSON.stringify(await within(4000, tab.send("Page.bringToFront"))));
  say("frames after it", await within(4000, tab.run<number>(FRAMES)));
  const other = await within(10_000, openTab(browser, SIZES[0], {}));
  if (typeof other === "string") say("another tab", other);
  else {
    say("another tab's frames", await within(4000, other.run<number>(FRAMES)));
    void within(4000, other.close());
  }
  say("stderr", `\n${browser.stderr()}`);
}

const t = await createTestServer({
  webDir: join(import.meta.dir, "../../apps/web/dist"),
  signedBlobs: false,
  env: { PUBLIC_URL: APP },
});
Bun.serve({
  port: 3999,
  hostname: "127.0.0.1",
  fetch: (req, srv) => t.realtime.fetch(req, srv, (r) => t.app.fetch(r)),
  websocket: t.realtime.websocket,
});
const ids = await seed(t, APP);
const total = { steps: 0, hangs: 0, other: 0 };
const manualAnchor = SIZE === "no-anchoring";
const size = SIZES.find((s) => s.name === SIZE) ?? SIZES[0];

async function worker(n: number) {
  for (let turn = 0; Date.now() < UNTIL; turn++) {
    const profile = mkdtempSync(join(tmpdir(), `shifts-repeat-${n}-`));
    const browser = await launch(findChrome(), profile, false, false);
    let tab: Tab | undefined;
    try {
      // An earlier tab closed in the same browser, as in the check.
      await visited(browser, APP, ids);
      tab = await openTab(browser, size, { cookies: ids.cookie, origin: APP, manualAnchor });
      if (CPU_RATE !== "1") await tab.send("Emulation.setCPUThrottlingRate", { rate: Number(CPU_RATE) });
      const on = tab;
      if (n === 0 && turn === 0) {
        // What each probe says of a page that draws, to read a hung one's against: mid-scroll, so its stack is the app's.
        on.at("control", 120_000);
        await on.navigate(`${APP}/org/${ids.orgId}/c/${ids.longChannelId}`);
        await on.settle();
        const scroll = on.run("window.__scroll(60, 2000, 260)");
        await Bun.sleep(1000);
        await probe(browser, on, "CONTROL");
        await scroll;
      }
      // One tab for a few turns, as the check's own keeps its tab over its steps.
      for (let i = 0; i < (MODE === "full" ? 3 : 20) && Date.now() < UNTIL; i++) {
        if (MODE === "full") {
          await on.guard(scrolling(on, APP, ids));
          total.steps += 1;
          await on.guard(resting(on, APP, ids));
          total.steps += 2;
        } else {
          on.at(`open ${turn}.${i}`, 120_000);
          await on.navigate(`${APP}/org/${ids.orgId}/c/${ids.longChannelId}`);
          await on.guard(on.settle());
          await on.guard(
            on.run(i % 2 ? "window.__rest(20)" : `window.__scroll(${process.env.STEP_PX ?? 60}, 60, 260)`),
          );
          total.steps += 1;
        }
      }
    } catch (e) {
      const message = (e as Error).message;
      const hung = message.includes("still at it after");
      total[hung ? "hangs" : "other"] += 1;
      console.log(`${hung ? "HANG" : "OTHER"} browser ${n} turn ${turn}: ${message}`);
      if (hung && tab) await within(90_000, probe(browser, tab, `HANG ${n}.${turn}`));
    } finally {
      if (tab) await within(4000, tab.close());
      browser.close(9);
      await within(5000, browser.exited);
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}
await Promise.all(Array.from({ length: BROWSERS }, (_, n) => worker(n)));
console.log(`TOTAL ${JSON.stringify({ SIZE, MODE, BROWSERS, CPU_RATE, ...total })}`);
process.exit(total.hangs ? 1 : 0);
