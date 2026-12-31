import { createContext } from "react";
import type { ColumnsShape } from "./logic";

/** The columns the window is laid out in, for the stack's screens as they are drawn; null: one, as on a phone. */
export const ShapeContext = createContext<Exclude<ColumnsShape, { kind: "one" }> | null>(null);

/** Among the pages of the window's columns, whose first one has the list's button (`useListAction`). */
export const PagesContext = createContext(false);
