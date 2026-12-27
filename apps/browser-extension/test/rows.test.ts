import { expect, test } from "bun:test";
import { el, live, pass, setupLive } from "./live";

setupLive();

type Item = { name: string; more: string };
const invoice = (n: number): Item => ({ name: `Invoice ${n}`, more: `$${n}0` });
const invoices = (count: number) => Array.from({ length: count }, (_, i) => invoice(i + 1));

/** A list that keeps its rows and writes others in them once one comes or goes, as many a page does. */
function list(at: string, first: Item[]) {
  let items = first;
  const deleted: string[] = [];
  const draw = () => {
    const on = el(at);
    while (on.children.length > items.length) on.lastElementChild?.remove();
    for (const [i, { name, more }] of items.entries()) {
      let row = on.children[i];
      if (!row) {
        row = on.appendChild(document.createElement("li"));
        row.innerHTML = "<b></b> <span></span> <button>Delete</button>";
        row.querySelector("button")?.addEventListener("click", () => {
          deleted.push(items[i]?.name ?? "");
          items = items.toSpliced(i, 1);
          draw();
        });
      }
      for (const [tag, words] of [["b", name] as const, ["span", more] as const]) {
        const part = row.querySelector(tag);
        if (part && part.textContent !== words) part.textContent = words;
      }
    }
  };
  draw();
  return {
    deleted,
    now(next: (items: Item[]) => Item[]) {
      items = next(items);
      draw();
    },
  };
}
/** The handles a reading gives the controls of this name, in the order they stand. */
const handles = (text: string, name = "Delete") =>
  text.split("\n").flatMap((line) => (line.includes(`"${name}"`) ? [/^e\d+/.exec(line)?.[0] ?? ""] : []));

test("an approval is for the row that the person was asked about", async () => {
  const page = await live(`<ul id="list"></ul>`);
  const rows = list("list", invoices(4));
  const ask = "risk destruction Deletes it for good / click Delete @ Invoice 3";
  const asked = await page.run(ask);
  expect(asked.hold).toMatchObject({ risk: "destruction", target: "Delete", beside: "Invoice 3 $30" });

  rows.now((all) => all.slice(1));
  const answer = await page.run("", { goesOn: asked.hold?.id });
  expect(rows.deleted).toEqual([]);
  expect(answer.ok).toBe(false);
  expect(answer.text).toContain("Invoice 4 $40");

  const again = await page.run(ask);
  expect(again.hold?.beside).toBe("Invoice 3 $30");
  await page.run("", { goesOn: again.hold?.id });
  expect(rows.deleted).toEqual(["Invoice 3"]);
});

test("an approval asks again once its row says something else, and not for what changes in others", async () => {
  const page = await live(`<ul id="list"></ul>`);
  const rows = list("list", invoices(4));
  const ask = "risk destruction Deletes it for good / click Delete @ Invoice 3";
  const says = (name: string, more: string) =>
    rows.now((all) => all.map((one) => (one.name === name ? { name, more } : one)));

  const first = await page.run(ask);
  says("Invoice 3", "$3,000");
  await page.run("", { goesOn: first.hold?.id });
  expect(rows.deleted).toEqual([]);

  const second = await page.run(ask);
  says("Invoice 1", "$11");
  await page.run("", { goesOn: second.hold?.id });
  expect(rows.deleted).toEqual(["Invoice 3"]);
});

test("how long ago something was is no change of its row", async () => {
  const ago = `<time datetime="2026-12-01T10:00">2 min ago</time>`;
  const page = await live(`<ul>
    <li>Chrome ${ago} <button>Remove</button></li>
    <li>Safari ${ago} <button id="safari">Remove</button></li></ul>`);
  let removed = 0;
  el("safari").addEventListener("click", () => removed++);
  const { hold } = await page.run("risk access Signs it out / click Remove @ Safari");
  for (const time of document.querySelectorAll("time")) time.textContent = "5 min ago";
  await page.run("", { goesOn: hold?.id });
  expect(removed).toBe(1);
});

test("a person is told what a menu that came from a row is about, and what stands by a button alone", async () => {
  const page = await live(`
    <ul><li><b>Invoice 1</b> <button aria-haspopup="menu" id="one">More</button></li>
      <li><b>Invoice 2</b> <button aria-haspopup="menu" id="two">More</button></li></ul>
    <div role="menu" id="menu" hidden><button role="menuitem">Delete</button></div>
    <section><h2>Workspace</h2><p>All of it goes.</p><div><button>Close account</button></div></section>`);
  for (const id of ["one", "two"]) el(id).addEventListener("click", () => el("menu").removeAttribute("hidden"));
  const { hold } = await page.run("click More @ Invoice 2 / risk destruction Deletes it / click Delete");
  expect(hold?.target).toBe("Delete");
  expect(hold?.beside).toContain("Invoice 2");
  el("menu").hidden = true;
  const alone = await page.run("risk destruction Ends it / click Close account");
  expect(alone.hold?.beside).toBe("Workspace All of it goes.");
});

for (const [count, why] of [
  [4, "with few others of its name"],
  [9, "with many others of its name"],
] as const)
  test(`a handle is of the row it was read in, ${why}`, async () => {
    const page = await live(`<ul id="list"></ul>`);
    const rows = list("list", invoices(count));
    const [, , third] = handles((await page.run("read")).text);
    rows.now((all) => all.slice(1));
    const answer = await page.run(`click ${third}`);
    expect(rows.deleted).toEqual([]);
    expect(answer.ok).toBe(false);
    expect(answer.text).toContain("Invoice 4 $40");
    // Shown the page again, its agent knows what stands there now.
    const [, , now] = handles((await page.run("read")).text);
    await page.run(`click ${now}`);
    expect(rows.deleted).toEqual(["Invoice 4"]);
  });

test("a handle that says which one is meant, or where something goes, is of its row too", async () => {
  const page = await live(`<ul id="list"></ul><div id="card">Card</div>`);
  const rows = list("list", invoices(9));
  const [, , third] = handles((await page.run("read")).text);
  rows.now((all) => all.slice(1));
  for (const script of [`click Delete @ ${third}`, `drag Card to ${third}`]) {
    const answer = await page.run(script);
    expect(answer.text).toContain("Invoice 4 $40");
  }
  expect(rows.deleted).toEqual([]);
});

test("a handle stays good for a row in which a number or a state changed", async () => {
  const people = ["Ana Souza", "Bia Lima", "Caio Reis"].map((name, i) => ({ name, more: `${i + 2} messages` }));
  const page = await live(`<ul id="list"></ul>`);
  const rows = list("list", people);
  const [, second] = handles((await page.run("read")).text);
  rows.now((all) => all.map((one) => ({ ...one, more: one.name === "Bia Lima" ? "Offline" : "8 messages" })));
  const answer = await page.run(`click ${second}`);
  expect(answer.text).toContain("Clicked “Delete”");
  expect(rows.deleted).toEqual(["Bia Lima"]);
});

test("the next page of a list has other rows, though somebody is on both", async () => {
  const mail = (all: string[]) =>
    all.map((one) => ({ name: one.split(": ")[0] ?? "", more: one.split(": ")[1] ?? "" }));
  const page = await live(`<ul id="list"></ul>`);
  const rows = list("list", mail(["Ana: Contract", "Bia: Lunch", "Caio: Rent", "Davi: Trip"]));
  const [, second] = handles((await page.run("read")).text);
  rows.now(() => mail(["Edu: Bill", "Bia: Payroll", "Fay: Party", "Gil: Keys"]));
  await page.run(`click ${second}`);
  expect(rows.deleted).toEqual([]);
});

test("what an agent named is still what it uses, though the list moved while its cursor was on its way", async () => {
  const page = await live(`<ul id="list"></ul>`);
  const rows = list("list", invoices(4));
  const work = page.run("click Delete @ Invoice 3");
  await pass(30);
  rows.now((all) => all.slice(1));
  await work;
  expect(rows.deleted).toEqual(["Invoice 3"]);
});
