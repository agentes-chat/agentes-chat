import type { Href, ImperativeRouter } from "expo-router";
import { landsOnRoot, stillHref } from "../links/landing";
import { asksMore, pageAddress } from "./logic";
import { columns } from "./store";

/** An address in words, whichever way it was given: a route's own name with its params in it. */
function hrefWords(href: Href): string {
  if (typeof href === "string") return href;
  const params = new URLSearchParams();
  let path = href.pathname;
  for (const [name, value] of Object.entries(href.params ?? {})) {
    if (value === undefined || value === null) continue;
    const words = encodeURIComponent(String(value));
    if (path.includes(`[${name}]`)) path = path.replace(`[${name}]`, words);
    else params.append(name, String(value));
  }
  return params.size > 0 ? `${path}?${params}` : path;
}

/**
 * Something asked for in the list, with the window in columns (ADR 0212): it takes the page's place, with no slide, as
 * a tap on a row does in the system's own apps, and the page left asks first when it holds something not saved. What
 * stood over that page goes too, once the new one is there (`Columns`). The page already open stays as it is, back from
 * whatever was opened over it. True: it is open, or on its way. False on a phone, and for what the page itself opens,
 * a sheet does or a place is: the router's own way.
 */
export function openBeside(router: Pick<ImperativeRouter, "push" | "replace" | "dismiss">, asked: Href): boolean {
  if (!columns.fromList() || !columns.inFront()) return false;
  const href = hrefWords(asked);
  if (landsOnRoot(href)) return false;
  const { page, above } = columns.get();
  if (page?.address === pageAddress(href) && !asksMore(href)) {
    if (above.length > 0) router.dismiss(above.length);
    columns.leave();
    return true;
  }
  const still = stillHref(href) as Href;
  if (page) router.replace(still);
  else router.push(still);
  return true;
}
