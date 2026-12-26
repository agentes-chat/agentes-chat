import { type GridBox, mergeAt, sameBox, spanBox, withMerges } from "./grid-view";
import type { GridLayout } from "./model";

/*
 * What is chosen on a sheet (ADR 0196, 0339): a cell, a block of them, whole rows or columns. A merged block is chosen
 * whole, and it is held by the rows and columns it is on: whoever puts one in before it doesn't slide it onto another.
 */

export interface GridSelection {
  /** The active cell. */
  row: number;
  col: number;
  /** The chosen block (the active cell inside it). */
  box: GridBox;
}

type Shape = Pick<GridLayout, "rows" | "cols" | "frozenRows" | "frozenCols" | "merges">;

/** The cell a touch or a key is on: a merged block is one. */
export function cellAt({ merges }: Pick<Shape, "merges">, row: number, col: number): GridSelection {
  const box = mergeAt(row, col, merges) ?? { r1: row, c1: col, r2: row, c2: col };
  return { row: box.r1, col: box.c1, box };
}

/**
 * What a touch chooses, by the row and column under it: a cell, a column by its letter (`row` -1), a row by its number
 * (`col` -1), all of it by the corner. Null on a sheet with nothing to choose.
 */
export function chosenAt(layout: Shape, { row, col }: { row: number; col: number }): GridSelection | null {
  const { rows, cols, frozenRows, frozenCols } = layout;
  if (rows <= 0 || cols <= 0) return null;
  if (row >= 0 && col >= 0) return cellAt(layout, row, col);
  const active = {
    row: row < 0 ? Math.min(frozenRows, rows - 1) : row,
    col: col < 0 ? Math.min(frozenCols, cols - 1) : col,
  };
  const box = {
    r1: row < 0 ? 0 : row,
    c1: col < 0 ? 0 : col,
    r2: row < 0 ? rows - 1 : row,
    c2: col < 0 ? cols - 1 : col,
  };
  return { ...active, box };
}

/** A cell chosen stretched over to another: the block between the two, whole merged blocks in it. */
export function stretchedTo(layout: Shape, chosen: GridSelection, to: { row: number; col: number }): GridSelection {
  const box = withMerges(spanBox(chosen, to), layout.merges);
  return { ...chosen, box };
}

/** Whether a row or column (or cell) under a finger is among the chosen ones already, so its menu is theirs. */
export function isChosen(layout: Shape, chosen: GridSelection, { row, col }: { row: number; col: number }): boolean {
  const { box } = chosen;
  const rows = row < 0 ? box.r1 === 0 && box.r2 === layout.rows - 1 : box.r1 <= row && row <= box.r2;
  const cols = col < 0 ? box.c1 === 0 && box.c2 === layout.cols - 1 : box.c1 <= col && col <= box.c2;
  return rows && cols;
}

/** One cell, or one merged block. */
export const isOneCell = (layout: Pick<Shape, "merges">, chosen: GridSelection): boolean =>
  sameBox(cellAt(layout, chosen.row, chosen.col).box, chosen.box);

export const sameChoice = (a: GridSelection | null, b: GridSelection | null): boolean =>
  a === b || (!!a && !!b && a.row === b.row && a.col === b.col && sameBox(a.box, b.box));

/** A choice held by what tells its rows and columns: the active cell, and the block's first and last ones. */
export interface PinnedChoice {
  chosen: GridSelection;
  rows: readonly (string | undefined)[];
  cols: readonly (string | undefined)[];
  /** All of the sheet's rows (or columns) were chosen: they still are once there are more. */
  allRows: boolean;
  allCols: boolean;
}

type Told = Shape & Pick<GridLayout, "rowIds" | "colIds">;

export function pinChoice(layout: Told, chosen: GridSelection): PinnedChoice {
  const { row, col, box } = chosen;
  return {
    chosen,
    rows: [row, box.r1, box.r2].map((at) => layout.rowIds?.[at]),
    cols: [col, box.c1, box.c2].map((at) => layout.colIds?.[at]),
    allRows: box.r1 === 0 && box.r2 === layout.rows - 1,
    allCols: box.c1 === 0 && box.c2 === layout.cols - 1,
  };
}

/** Where a pinned choice is on the sheet as it is now. A row or column of it that is gone gives way to what took its place. */
export function choiceNow(layout: Told, pinned: PinnedChoice): GridSelection | null {
  const { rows, cols } = layout;
  if (rows <= 0 || cols <= 0) return null;
  const { chosen } = pinned;
  const [row, r1, r2] = placesNow(pinned.rows, [chosen.row, chosen.box.r1, chosen.box.r2], layout.rowIds, rows);
  const [col, c1, c2] = placesNow(pinned.cols, [chosen.col, chosen.box.c1, chosen.box.c2], layout.colIds, cols);
  const box = withMerges(
    {
      r1: pinned.allRows ? 0 : Math.min(r1, r2),
      c1: pinned.allCols ? 0 : Math.min(c1, c2),
      r2: pinned.allRows ? rows - 1 : Math.max(r1, r2),
      c2: pinned.allCols ? cols - 1 : Math.max(c1, c2),
    },
    layout.merges,
  );
  const now = {
    row: Math.max(box.r1, Math.min(box.r2, row)),
    col: Math.max(box.c1, Math.min(box.c2, col)),
    box,
  };
  return sameChoice(now, chosen) ? chosen : now;
}

function placesNow(
  told: readonly (string | undefined)[],
  were: readonly [number, number, number],
  ids: readonly string[] | undefined,
  length: number,
): [number, number, number] {
  const now = (i: 0 | 1 | 2) => {
    const id = told[i];
    const was = Math.min(were[i], length - 1);
    if (id === undefined || !ids || ids[was] === id) return was;
    const at = ids.indexOf(id);
    return at < 0 ? was : at;
  };
  return [now(0), now(1), now(2)];
}
