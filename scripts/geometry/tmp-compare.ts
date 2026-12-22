// Temporary: the rules as main has them beside this branch's, on the same screens. Usage: tmp-compare.ts <dir> <base rules.js> <n/m> <out.json>
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleCss, coverage, findChrome, launch, openTab, parseShard, sliceOf, writeFrame } from "./check";

const [dir = "", base = "", slice, report = "compare.json"] = process.argv.slice(2);
const OPEN = `window.__names = Object.keys(rules);
window.__rule = (k) => { const out = []; const a = performance.now(); rules[k](out); const ms = performance.now() - a; return { ms, out: out.map(({ node, ...f }) => (kitOnly(f.el) && kitOnly(f.box) && node ? { ...f, at: placeOf(node) } : f)) }; };
window.__start = () => { stackToolbars(); seenOf = new Map(); };
window.geometry = {`;
const LONGER = Number(process.env.LONGER ?? 0);
const open = (src: string) =>
  src
    .replace("window.geometry = {", OPEN)
    .replace(/for \(const \[n, reach\] of rings\) \{\n(.*longest.*\n)*.*continue;\n/, (m) => `${m}for (const k of Object.keys(reach)) reach[k] += ${LONGER};\n`);
const COMPARED = (process.env.COMPARED ?? "focusring").split(",");
// The base file's rules under other names, each in its own closure with its own helpers.
const other = (src: string) =>
  open(src).replaceAll("window.__", "window.__old").replace("window.geometry = {", "window.__oldgeometry = {")
    .replace(/for \(const el of controls\) \{\s*el\.focus/, (m) => `window.__oldn = controls.length; ${m}`)
    .replace("rings.set(n, reach);", "rings.set(n, reach); window.__reach = Math.max(window.__reach ?? 0, ...Object.values(reach));");
const mine = (src: string) => open(src).replace(/for \(const el of controls\) \{\s*el\.focus/, (m) => `window.__newn = controls.length; ${m}`);

const out = mkdtempSync(join(tmpdir(), "geometry-"));
const N = Math.max(1, Number(process.env.GEOMETRY_BROWSERS) || 1);
const browsers = await Promise.all(Array.from({ length: N }, (_, i) => launch(findChrome(), join(out, `p${i}`))));
const time: Record<string, number> = {};
const spend = (k: string, ms: number) => (time[k] = (time[k] ?? 0) + ms);
const sums = { screens: 0, passes: 0, oldControls: 0, newControls: 0, oldFindings: 0, newFindings: 0, reach: 0 };
const differ: unknown[] = [];
const slow: [number, string][] = [];
try {
  const css = await bundleCss(out);
  const frames = writeFrame(out, css, await bundleCss(out, "reverse"));
  if (process.env.CSS) for (const f of ["frame.html", "frame-rev.html"]) writeFileSync(join(out, f), readFileSync(join(out, f), "utf8").replace("<style>", `<style>${process.env.CSS}`));
  writeFileSync(join(out, "rules.js"), `${mine(readFileSync(join(import.meta.dir, "rules.js"), "utf8"))}\n${other(readFileSync(base, "utf8"))}`);
  const read = (n: string) => readFileSync(join(dir, n), "utf8");
  const covering = performance.now();
  const picks: string[] = process.env.PICKS
    ? JSON.parse(readFileSync(process.env.PICKS, "utf8"))
    : await coverage(readdirSync(dir).filter((f) => f.endsWith(".html")), read);
  spend("coverage", performance.now() - covering);
  const queue = sliceOf(picks, parseShard(slice)).sort((a, b) => read(b).length - read(a).length);
  if (process.env.FIRST) queue.unshift(process.env.FIRST);
  await Promise.all(
    browsers.map(async (b) => {
      const tab = await openTab(b.send, frames.url);
      const rev = await openTab(b.send, frames.reverse);
      const names = await tab.run<string[]>("__names");
      const oldNames = await tab.run<string[]>("__oldnames");
      for (let name = queue.shift(); name; name = queue.shift()) {
        const from = performance.now();
        const raw = read(name);
        const cut = raw.indexOf("-->");
        const load = `geometry.load(${JSON.stringify(raw.slice(cut + 4))})`;
        const timed = async <T>(k: string, f: () => Promise<T>) => {
          const a = performance.now();
          const r = await f();
          spend(k, performance.now() - a);
          return r;
        };
        await tab.run("document.body.innerHTML = ''; delete document.documentElement.dataset.textSize"); await tab.resize(1280);
        await rev.run("document.body.innerHTML = ''"); await rev.resize(1280);
        await timed("load", () => tab.run(load));
        await timed("load reverse", () => rev.run(load));
        sums.screens++;
        for (const width of [1280, 320, 390])
          for (const size of ["", ...(raw.includes("ac-msg") ? ["xs", "xl"] : [])]) {
            await tab.run(size ? `document.documentElement.dataset.textSize = "${size}"` : "delete document.documentElement.dataset.textSize");
            if (!size) {
              await timed("resize", async () => { await tab.resize(width); await tab.run("document.body.offsetHeight"); });
              await timed("resize reverse", async () => { await rev.resize(width); await rev.run("document.body.offsetHeight"); });
              await timed("styles", () => tab.run("geometry.styles().length"));
              await timed("styles reverse", () => rev.run("geometry.styles().length"));
            }
            sums.passes++;
            type R = { ms: number; out: Record<string, unknown>[] };
            const got = await tab.run<Record<string, R>>(`(() => { __start(); return Object.fromEntries(__names.map((k) => [k, __rule(k)])); })()`);
            const old = await tab.run<Record<string, R>>(`(() => { __oldstart(); return Object.fromEntries(${JSON.stringify(COMPARED)}.map((k) => [k, __oldrule(k)])); })()`);
            const n = await tab.run<{ o: number; n: number; r: number }>("({ o: window.__oldn ?? 0, n: window.__newn ?? 0, r: window.__reach ?? 0 })");
            sums.oldControls += n.o;
            sums.newControls += n.n;
            sums.reach = Math.max(sums.reach, n.r);
            for (const k of names) spend(`rule ${k}`, got[k]?.ms ?? 0);
            for (const k of COMPARED) {
              spend(`old ${k}`, old[k]?.ms ?? 0);
              const [a, b] = [old[k]?.out ?? [], got[k]?.out ?? []].map((l) => l.map((f) => JSON.stringify(f)).sort());
              sums.oldFindings += a?.length ?? 0;
              sums.newFindings += b?.length ?? 0;
              if (a?.join("\n") !== b?.join("\n"))
                differ.push({ name, width, size, rule: k, lost: a?.filter((x) => !b?.includes(x)), added: b?.filter((x) => !a?.includes(x)) });
            }
            void oldNames;
          }
        slow.push([Math.round(performance.now() - from), name]);
      }
    }),
  );
} finally {
  for (const b of browsers) b.close();
  await Promise.all(browsers.map((b) => b.exited));
  rmSync(out, { recursive: true, force: true });
}
const rounded = Object.fromEntries(Object.entries(time).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, Math.round(v)]));
writeFileSync(report, JSON.stringify({ sums, differ, time: rounded, slow: slow.sort((a, b) => b[0] - a[0]).slice(0, 30) }));
console.log(JSON.stringify(sums));
console.log("differ", differ.length, JSON.stringify(differ.slice(0, 5)));
console.log(Object.entries(rounded).slice(0, 40).map(([k, v]) => `${v} ${k}`).join("\n"));
process.exit(differ.length ? 1 : 0);
