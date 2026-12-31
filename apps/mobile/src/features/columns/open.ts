import type { Href, ImperativeRouter } from "expo-router";
import { landsOnRoot, stillHref } from "../links/landing";
import { asksMore, hrefWords, opensWhole, pageAddress } from "./logic";
import { columns } from "./store";

/**
 * Something asked for in the list, with the window in columns (ADR 0212): the first is pushed on the page's side, with
 * the system's own slide, and the next one takes its place with none, as a tap on a row does in the system's own apps,
 * the page left asking first when it holds something not saved. What stood over that page goes too, once the new one is
 * there. The page already open stays as it is, back from whatever was opened over it. True: it is open, or on its way.
 * False on a phone, and for what the page itself opens, a sheet does, a place is or takes the whole window: the router's
 * own way.
 */
export function openBeside(router: Pick<ImperativeRouter, "push" | "replace" | "dismiss">, asked: Href): boolean {
  if (!columns.fromList()) return false;
  const href = hrefWords(asked);
  if (landsOnRoot(href) || opensWhole(href) || !columns.takes(href)) return false;
  const { page, above } = columns.get();
  if (page?.address === pageAddress(href) && !asksMore(href)) {
    if (above.length > 0) router.dismiss(above.length);
    return true;
  }
  if (page) router.replace(stillHref(href) as Href);
  else router.push(asked);
  return true;
}
