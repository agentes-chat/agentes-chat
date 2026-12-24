import { expect, test } from "bun:test";
import { Turns } from "../src/turns";

test("plans share a tab, and one that asked to be alone runs with nobody else in it, in the order they came", async () => {
  const turns = new Turns();
  const said: string[] = [];
  const plan = async (name: string, alone: boolean, ms: number, tab = 1) => {
    const end = await turns.take(tab, alone);
    said.push(`${name} in`);
    await Bun.sleep(ms);
    said.push(`${name} out`);
    end();
  };
  await Promise.all([
    plan("a", false, 20),
    plan("b", false, 10),
    plan("title", true, 10),
    plan("colour", true, 5),
    plan("c", false, 5),
    plan("other tab", true, 1, 2),
  ]);
  expect(said.filter((s) => !s.startsWith("other"))).toEqual([
    "a in",
    "b in",
    "b out",
    "a out",
    "title in",
    "title out",
    "colour in",
    "colour out",
    "c in",
    "c out",
  ]);
  expect(said.indexOf("other tab out")).toBeLessThan(said.indexOf("title in"));
  // Nothing stays behind to hold the next one.
  (await turns.take(1, true))();
});
