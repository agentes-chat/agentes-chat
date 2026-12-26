import { APP_COOKIE } from "@agenteschat/engine";

/**
 * What passes between a visitor's browser and an agent's app (ADR 0345): the app's cookies both ways, and the headers of
 * its answers. What its request loses besides is the road's (`headersToApp`).
 */

/** Before the name of an app's cookie its page can't read: a neighbour app can't plant one of a `__Host-` name. */
const HIDDEN = "__Host-app-";

/** A `Cookie` header's names and values, as sent and in order. */
export const cookiesIn = (header: string | null): [name: string, value: string][] =>
  (header ?? "").split(/;\s*/).flatMap((pair) => {
    const at = pair.indexOf("=");
    return at > 0 ? [[pair.slice(0, at).trim(), pair.slice(at + 1)]] : [];
  });

/**
 * The cookies as the app set them: the hidden ones under their own names, before a plain one of the same name, which any
 * neighbour could have planted. Ours is left out.
 */
export function cookiesToApp(header: string | null): string {
  const all = cookiesIn(header).filter(([name]) => name !== APP_COOKIE);
  const hidden = all.flatMap(([name, value]) => (name.startsWith(HIDDEN) ? [[name.slice(HIDDEN.length), value]] : []));
  const names = new Set(hidden.map(([name]) => name));
  const plain = all.filter(([name]) => !name.startsWith(HIDDEN) && !names.has(name));
  return [...hidden, ...plain].map(([name, value]) => `${name}=${value}`).join("; ");
}

/**
 * An app's `Set-Cookie` lines as the browser gets them: for its own name alone, and those its page can't read hidden
 * under `HIDDEN`. The others keep their name, `Path` and `SameSite`, since the page's own code reads, changes and deletes
 * them. None is `Partitioned`: while every app's name is on one site, a browser gives the partitioned cookies of all of
 * them one small room, and an app that fills it signs people out of the others.
 *
 * A cookie has one of two names here where the app knows one, so setting it one way ends the other the visitor `sent`:
 * a server often forgets a hidden cookie with a line that doesn't say `HttpOnly`.
 */
export function cookiesFromApp(lines: readonly string[], sent: string | null): string[] {
  const had = new Set(cookiesIn(sent).map(([name]) => name));
  return lines.flatMap((line) => {
    const [pair = "", ...attributes] = line.split(";").map((part) => part.trim());
    const name = pair.slice(0, Math.max(0, pair.indexOf("="))).trim();
    if (!name || name.toLowerCase() === APP_COOKIE.toLowerCase()) return [];
    const kept = (pattern: RegExp) => attributes.filter((a) => pattern.test(a));
    const path = kept(/^path=/i).slice(-1);
    const out = [];
    if (kept(/^httponly$/i).length > 0) {
      out.push([`${HIDDEN}${pair}`, "Path=/", "Secure", "HttpOnly", "SameSite=None", ...kept(/^(max-age|expires)=/i)]);
      if (had.has(name)) out.push([`${name}=`, path[0] ?? "Path=/", "Secure", "Max-Age=0"]);
    } else {
      out.push([pair, ...path, "Secure", ...kept(/^(samesite|max-age|expires)=/i)]);
      if (had.has(HIDDEN + name)) out.push([`${HIDDEN}${name}=`, "Path=/", "Secure", "Max-Age=0"]);
    }
    return out.map((parts) => parts.join("; "));
  });
}

/**
 * What the app kept in this browser goes: its storage, its cache and the cookies the visitor `sent`, all but ours, by
 * name. Never `"cookies"`, which would end those of every app: a browser counts all their names as one site. One the
 * app's page reads at a deeper `Path` isn't among them, and stays.
 */
export function forgetApp(headers: Headers, sent: string | null) {
  headers.set("clear-site-data", '"cache", "storage"');
  for (const name of new Set(cookiesIn(sent).map(([name]) => name)))
    if (name !== APP_COOKIE) headers.append("set-cookie", `${name}=; Path=/; Secure; Max-Age=0`);
}

/**
 * What an app's answer never says: who may frame or read it, what would outlive the app in the browser, orders to the
 * web server or the cache in front, and what holds for the connection to the app alone.
 */
const NOT_SAID =
  /^(x-frame-options|clear-site-data|access-control-.*|strict-transport-security|service-worker-allowed|alt-svc|nel|report-to|x-accel-.*|x-sendfile|x-lighttpd-.*|surrogate-.*|(.*-)?cdn-cache-control|cache-tags?|cf-.*|set-cookie2?|connection|keep-alive|proxy-.*|transfer-encoding|trailer|upgrade)$/;

/** An app's own policy, except who may frame it. A comma parts two policies, a semicolon two rules of one. */
const ownPolicy = (policy: string) =>
  policy
    .split(",")
    .map((one) =>
      one
        .split(";")
        .filter((rule) => rule.trim() && !/^\s*frame-ancestors(\s|$)/i.test(rule))
        .join(";"),
    )
    .filter(Boolean)
    .join(",");

/** The headers of anything an app's name answers. `page`: the origin of the page that holds the app. */
export function appNameHeaders(headers: Headers, page: string): Headers {
  headers.append("content-security-policy", `frame-ancestors 'self' ${page}`);
  headers.set("cross-origin-resource-policy", "same-origin");
  headers.set("origin-agent-cluster", "?1");
  headers.set("referrer-policy", "same-origin");
  headers.set("x-robots-tag", "noindex, nofollow, noarchive");
  headers.set("cdn-cache-control", "no-store");
  if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
  return headers;
}

/** The headers of an app's answer as the visitor's browser gets them. `framed`: it asked for a page. */
export function headersFromApp(from: Headers, asked: { cookie: string | null; framed: boolean }, page: string) {
  const to = new Headers();
  for (const [name, value] of from) if (!NOT_SAID.test(name)) to.append(name, value);
  for (const line of cookiesFromApp(from.getSetCookie(), asked.cookie)) to.append("set-cookie", line);
  const policy = ownPolicy(to.get("content-security-policy") ?? "");
  if (policy) to.set("content-security-policy", policy);
  else to.delete("content-security-policy");
  const isPage = asked.framed || /^\s*(text\/html|application\/xhtml\+xml)/i.test(to.get("content-type") ?? "");
  // Asked for again each time, whatever its type: a browser opens from its cache, in a tab of its own, what an app may
  // have fetched there, with no notice, nobody checked and the app perhaps ended. Not by type, which a browser guesses.
  const stored = !isPage && !/\bno-store\b/i.test(to.get("cache-control") ?? "");
  to.set("cache-control", stored ? "private, no-cache" : "no-store");
  return appNameHeaders(to, page);
}
