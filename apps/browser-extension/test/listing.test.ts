import { expect, test } from "bun:test";
import { isLong, type Listed, listed } from "../src/listing";

const list = (items: [label: string, holds?: string][]) => {
  let next = 1;
  const controls = items.map(
    ([label, holds = ""]): Listed => ({ ref: () => `e${next++}`, kind: "button", label, holds }),
  );
  return [...listed(controls)].map(([, line]) => line);
};
const steps = (name: string, on: number[]) =>
  Array.from({ length: 16 }, (_, i): [string, string] => [
    `${name}, step ${i + 1}`,
    on.includes(i + 1) ? " pressed" : "",
  ]);

test("controls that count up take one line, with the ones that are on", () => {
  expect(list([["Play"], ...steps("Kick", [1, 5]), ...steps("Snare", []), ["Clear"]])).toEqual([
    'e1 button "Play"',
    '16 button in a row, "Kick, step 1" to "Kick, step 16", pressed: 1, 5',
    '16 button in a row, "Snare, step 1" to "Snare, step 16"',
    'e2 button "Clear"',
  ]);
});

test("numbers that don't count up, a short row and fields with a value keep a line each", () => {
  const orders: [string][] = [["Order 7"], ["Order 12"], ["Order 40"], ["Order 41"], ["Order 90"], ["Order 95"]];
  expect(list(orders)).toHaveLength(6);
  expect(list([["Page 1"], ["Page 2"], ["Page 3"]])).toHaveLength(3);
  expect(list(Array.from({ length: 8 }, (_, i) => [`Guest ${i + 1}`, ` = "Ana ${i}"`]))).toHaveLength(8);
});

test("a keyboard of hundreds of keys is a few lines, and a table of as many controls isn't", () => {
  const control = (label: string) => ({ kind: "button", label, holds: "" });
  const keys = ["C4", "D4", "E4", "F4"].flatMap((note) =>
    Array.from({ length: 32 }, (_, i) => control(`${note}, step ${i + 1}`)),
  );
  const table = Array.from({ length: 64 }, (_, i) => [control(`Order ${i}`), control(`See ${i}`)]).flat();
  expect(isLong(keys, 4)).toBe(false);
  expect(isLong(keys, 3)).toBe(true);
  expect(isLong(table, 40)).toBe(true);
});
