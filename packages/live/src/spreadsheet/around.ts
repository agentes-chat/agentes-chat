import type { CellValue } from "./values";

/*
 * What stands around a cell (ADR 0196): the table it is in, the names over its columns, the numbers right by it. One
 * rule for every app, so sorting takes the same rows along and a sum starts with the same numbers on each.
 */

/** A sheet as these read it: how large it is, how many of its rows stay on top, what each cell comes to. */
export interface SheetAround {
  rows: number;
  cols: number;
  frozenRows: number;
  value(row: number, col: number): CellValue;
}

/** A block of cells by index, first and last ones in it. */
export interface SheetBlock {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

const isEmpty = (value: CellValue) => value === null || value === "";

/** The block of filled cells a cell is in, or touches. */
export function tableAround(sheet: SheetAround, row: number, col: number): SheetBlock {
  const table = { r1: row, c1: col, r2: row, c2: col };
  const holds = ({ r1, c1, r2, c2 }: SheetBlock) => {
    for (let r = Math.max(0, r1); r <= Math.min(r2, sheet.rows - 1); r++)
      for (let c = Math.max(0, c1); c <= Math.min(c2, sheet.cols - 1); c++)
        if (!isEmpty(sheet.value(r, c))) return true;
    return false;
  };
  // A row that only touches a corner of it is of it too.
  const across = (r: number) => holds({ r1: r, c1: table.c1 - 1, r2: r, c2: table.c2 + 1 });
  const down = (c: number) => holds({ ...table, c1: c, c2: c });
  const size = () => (table.r2 - table.r1 + 1) * (table.c2 - table.c1 + 1);
  for (let was = 0; was !== size(); ) {
    was = size();
    while (across(table.r1 - 1)) table.r1--;
    while (across(table.r2 + 1)) table.r2++;
    while (down(table.c1 - 1)) table.c1--;
    while (down(table.c2 + 1)) table.c2++;
  }
  return table;
}

/** Whether a block's first row names its columns: words alone, one of them over something that isn't words. */
export function hasHeader(sheet: SheetAround, { r1, c1, r2, c2 }: SheetBlock): boolean {
  if (r2 <= r1) return false;
  let names = false;
  for (let c = c1; c <= c2; c++) {
    const top = sheet.value(r1, c);
    if (isEmpty(top)) continue;
    if (typeof top !== "string") return false;
    const under = sheet.value(r1 + 1, c);
    names ||= !isEmpty(under) && typeof under !== "string";
  }
  return names;
}

/**
 * What sorting moves with these cells chosen: themselves, or with one alone the table it is in. A column chosen whole
 * takes every row of the sheet along, or its values would end up beside another row's. Frozen rows stay where they are,
 * and so does a first row that names the columns (`header`).
 */
export function sortArea(
  sheet: SheetAround,
  chosen: SheetBlock,
  row: number,
  col: number,
): { area: SheetBlock; header: boolean } {
  const { rows, cols, frozenRows } = sheet;
  const alone = chosen.r1 === chosen.r2 && chosen.c1 === chosen.c2;
  const whole = chosen.r1 === 0 && chosen.r2 === rows - 1;
  const all = whole ? { ...chosen, c1: 0, c2: cols - 1 } : alone ? tableAround(sheet, row, col) : chosen;
  const area = all.r1 < frozenRows && frozenRows <= all.r2 ? { ...all, r1: frozenRows } : all;
  return { area, header: hasHeader(sheet, area) };
}

/** The run of numbers that ends right over a cell, or else right before it: what a sum there starts with. */
export function numbersBy(sheet: SheetAround, row: number, col: number): SheetBlock | null {
  const from = (end: number, value: (i: number) => CellValue) => {
    let i = end;
    while (i > 0 && typeof value(i - 1) === "number") i--;
    return i;
  };
  const top = from(row, (r) => sheet.value(r, col));
  if (top < row) return { r1: top, c1: col, r2: row - 1, c2: col };
  const left = from(col, (c) => sheet.value(row, c));
  return left < col ? { r1: row, c1: left, r2: row, c2: col - 1 } : null;
}
