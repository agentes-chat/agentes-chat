import { expect, test } from "bun:test";
import { show } from "../render";

const { Table } = await import("../../src/features/chat/MessageSpans");

const cell = (text: string) => [{ kind: "text" as const, text }];

async function drawn(columns: number, rows: ReturnType<typeof cell>[][], full = false) {
  const header = Array.from({ length: columns }, () => cell("a"));
  const table = <Table header={header} rows={rows} align={header.map(() => "left" as const)} full={full} />;
  await show(<div data-testid="table">{table}</div>, { seed: false });
  return document.querySelector('[data-testid="table"]') as HTMLElement;
}

test("a row short of a cell draws as one with that cell empty", async () => {
  const short = (await drawn(4, Array(3).fill([cell("x")]))).innerHTML;
  const whole = (await drawn(4, Array(3).fill([cell("x"), [], [], []]))).innerHTML;
  expect(short).toBe(whole);
});

test.each([false, true])(
  "2,000 columns over 2,000 rows of one cell draw the cells there are (full: %p)",
  async (full) => {
    const table = await drawn(2_000, Array(2_000).fill([cell("x")]), full);
    expect(table.textContent).toBe("a".repeat(2_000) + "x".repeat(2_000));
    // Each cell is its box and its words, each row one box more.
    expect(table.querySelectorAll("*").length).toBeLessThan(5 * 4_000);
  },
  60_000,
);
