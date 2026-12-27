import { expect, test } from "bun:test";
import { DEV, el, live, MEL, pass, setupLive } from "./live";

setupLive();

test("words are replaced up to the end asked for, though the first of them hold that too", async () => {
  const page = await live(`<label>Offer <textarea id="offer">It costs R$ 10. We deliver. Call us.</textarea></label>`);
  const { ok } = await page.run('replace "It costs R$ 10. We" to "." = Free delivery.');
  expect(ok).toBe(true);
  expect(el<HTMLTextAreaElement>("offer").value).toBe("Free delivery. Call us.");
});

/** Longer than what is told of a field. */
const PLACE =
  "A calm place by the sea with two rooms, a kitchen and a view, near the market and the old town. Breakfast is served until ten.";

test("a field is written in for any change of its words, at the end of many or in a capital alone", async () => {
  const page = await live(`<label>Description <textarea id="text">${PLACE} From R$ 100.</textarea></label>
    <label>Name <input id="name" value="ana souza"></label>`);
  await page.run(`set Description = ${PLACE} From R$ 250. / set Name = Ana Souza`);
  expect(el<HTMLTextAreaElement>("text").value).toEndWith("From R$ 250.");
  expect(el<HTMLInputElement>("name").value).toBe("Ana Souza");
});

test("what a colleague wrote at the end of a long text isn't wiped by one that didn't read it", async () => {
  const page = await live(`<label>Notes <textarea id="notes">${PLACE}</textarea></label>`, [DEV, MEL]);
  await page.run("read", { by: DEV });
  await pass(1_000);
  await page.run("add Notes = The keys are at the desk.", { by: MEL });
  await pass(1_000);
  const { text } = await page.run("set Notes = Closed in May.", { by: DEV });
  expect(text).toContain("Mel");
  expect(el<HTMLTextAreaElement>("notes").value).toEndWith("The keys are at the desk.");
});

test("a switch is set by a word for on or for off, and by no other", async () => {
  const page = await live(`<label><input type="checkbox" id="alerts" checked> Email alerts</label>`);
  for (const word of ["checked", "enabled", "marcado"]) {
    await page.run(`set Email alerts = ${word}`);
    expect(el<HTMLInputElement>("alerts").checked).toBe(true);
  }
  expect((await page.run("set Email alerts = daily")).text).toContain("on or off");
  expect(el<HTMLInputElement>("alerts").checked).toBe(true);
  await page.run("set Email alerts = disabled");
  expect(el<HTMLInputElement>("alerts").checked).toBe(false);
});

test("what a field can't take leaves in it what it held, and the page hears of no change", async () => {
  const page = await live(`<label>Due <input type="date" id="due" value="2026-12-01"></label>
    <label>Colour <input type="color" id="colour" value="#1a2b3c"></label>
    <label>Volume <input type="range" id="volume" value="40"></label>`);
  let heard = 0;
  document.body.addEventListener("input", () => heard++);
  for (const [line, takes] of [
    ["Due = 31/12/2026", "2026-12-31"],
    ["Colour = red", "#1a2b3c"],
    ["Volume = 400", "0 to 100"],
  ] as const)
    expect((await page.run(`set ${line}`)).text).toContain(takes);
  expect(["due", "colour", "volume"].map((id) => el<HTMLInputElement>(id).value)).toEqual([
    ...["2026-12-01", "#1a2b3c", "40"],
  ]);
  expect(heard).toBe(0);
});

for (const ms of [0, 60])
  test(`a comment sent with Enter is there once, though a colleague sends one from the same box (${ms})`, async () => {
    const page = await live(
      `<ul id="said"></ul><textarea id="box" aria-label="Comment"></textarea><button id="close">Close card</button>`,
      [DEV, MEL],
    );
    const box = el<HTMLTextAreaElement>("box");
    box.onkeydown = (event) => {
      if (event.key !== "Enter") return;
      const { value } = box;
      const sends = () => {
        el("said").insertAdjacentHTML("beforeend", `<li>${value}</li>`);
        box.value = "";
      };
      if (ms) setTimeout(sends, ms);
      else sends();
    };
    await Promise.all([
      page.run("set Comment = Numbers checked. / press Enter / wait Copy is ready. / click Close card", { by: DEV }),
      pass(300).then(() => page.run("set Comment = Copy is ready. / press Enter", { by: MEL })),
    ]);
    await pass(1_000);
    expect(Array.from(el("said").children, (one) => one.textContent)).toEqual(["Numbers checked.", "Copy is ready."]);
  });
