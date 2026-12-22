// CPU by Chrome process type over a few screens, as check.ts drives them
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const S = import.meta.dir;
const { launch, openTab, bundleCss, writeFrame, findChrome } = await import("./check");
const { readdirSync } = await import("node:fs");
const whole = process.env.WHOLE !== "0", css = process.env.CSS ?? "";
const out = mkdtempSync("/tmp/prof-"); const prof = join(out, "p");
const b = await launch(findChrome(), prof, false, whole);
try {
  const frames = writeFrame(out, await bundleCss(out), await bundleCss(out, "reverse"));
  if (css) for (const f of ["frame.html", "frame-rev.html"]) writeFileSync(join(out, f), readFileSync(join(out, f), "utf8").replace("<style>", `<style>${css}`));
  const tab = await openTab(b.send, frames.url), rev = await openTab(b.send, frames.reverse);
  const names = readdirSync(join(process.env.DIR!)).filter((_, i) => i % 420 === 0);
  const cpu = async () => (await b.send<any>("SystemInfo.getProcessInfo")).processInfo as { type: string; id: number; cpuTime: number }[];
  const before = await cpu(); const t0 = performance.now(); let findings = "";
  for (const name of names) {
    const raw = readFileSync(join(process.env.DIR!, name), "utf8"); const cut = raw.indexOf("-->"); const load = `geometry.load(${JSON.stringify(raw.slice(cut + 4))})`;
    await Promise.all([tab, rev].map(async (t) => { await t.run("document.body.innerHTML = ''; delete document.documentElement.dataset.textSize"); await t.resize(1280); await t.run(load); }));
    for (const w of [1280, 320, 390]) for (const size of ["", ...(raw.includes("ac-msg") ? ["xs", "xl"] : [])]) {
      await tab.run(size ? `document.documentElement.dataset.textSize="${size}"` : "delete document.documentElement.dataset.textSize");
      if (!size) { await Promise.all([tab.resize(w), rev.resize(w)]); const [x, y] = await Promise.all([tab.run<number[]>("geometry.styles()"), rev.run<number[]>("geometry.styles()")]); findings += Bun.hash(x.join()) + Bun.hash(y.join()).toString(); }
      findings += JSON.stringify(await tab.run("geometry.detect()"));
    }
  }
  const wall = performance.now() - t0; const after = await cpu(); const by: Record<string, number> = {};
  for (const p of after) by[p.type] = (by[p.type] ?? 0) + p.cpuTime - (before.find((q) => q.id === p.id)?.cpuTime ?? 0);
  console.log(`whole=${whole} css=${css.slice(0, 40)}`, names.length, "screens wall", Math.round(wall), "ms", JSON.stringify(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, +v.toFixed(1)]))), "findings", Bun.hash(findings).toString(36));
} finally { b.close(); await b.exited; rmSync(out, { recursive: true, force: true }); }
process.exit();
