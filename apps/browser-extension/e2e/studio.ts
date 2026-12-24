import assert from "node:assert/strict";
import { resolve } from "node:path";
import { crewOn, show } from "./crew";

/**
 * Five agents finish a video in one editor at the same time: one timeline, one time cursor and one panel for them all,
 * in a real browser with the real extension and server. What each of them writes is here.
 */
const site = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () => new Response(Bun.file(resolve(import.meta.dir, "studio.html"))),
});
const url = `http://localhost:${site.port}/projeto`;
const { page, ask, close } = await crewOn(url, ["Mel", "Nina", "Otto", "Rui"]);
type Item = { name: string; from: number; to: number; fields: Record<string, string> };
type Studio = { items: Item[]; effects: Record<string, string>; time: number };
const studio = () => page.evaluate<Studio>("window.studio()");
const item = async (name: string) => (await studio()).items.find((one) => one.name === name);
try {
  // Taken by the hand: an edge that the page follows from its window, and a card the browser carries.
  const trim = await ask(0, "drag right edge of Selecionar trilha.mp3 to right edge of Selecionar farol.mp4");
  show("trim", trim);
  assert(!trim.isError, trim.content);
  assert.equal((await item("trilha.mp3"))?.to, 12);
  const effect = await ask(0, "drag Dissolver to Corte 2");
  show("effect", effect);
  assert(!effect.isError, effect.content);
  assert.deepEqual((await studio()).effects, { 2: "Dissolver" });
  const nowhere = await ask(0, "drag Dissolver to Selecionar trilha.mp3");
  show("nowhere", nowhere);
  assert(nowhere.isError && nowhere.content.includes("takes “Dissolver”"), nowhere.content);
  // What has no name is pointed at in a picture, whose pixels need not be the window's.
  const blind = await ask(1, "click 300,300");
  assert(blind.isError && blind.content.includes("screenshot"), blind.content);
  const seen = await ask(1, "screenshot");
  show("picture", seen);
  const [, width] = /(\d+) by \d+ pixels/.exec(seen.content) ?? [];
  const scale = Number(width) / (await page.evaluate<number>("innerWidth"));
  const [left, top] = await page.evaluate<[number, number]>(
    "(({ left, top }) => [left + 7.5 * 40, top + 9])(document.querySelector('#ruler').getBoundingClientRect())",
  );
  const [x, y] = [left, top].map((at) => Math.round(at * scale));
  const pointed = await ask(1, `click ${x},${y}`);
  show("point", pointed);
  assert(!pointed.isError && pointed.content.includes(`Clicked ${x},${y}.`), pointed.content);
  assert.equal((await studio()).time, 7.5);
} finally {
  await close();
  await site.stop(true);
}
process.exit(0);
