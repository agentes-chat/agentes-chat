import { isUnderDomain, siteDomain } from "@agenteschat/adapters";
import type { Config } from "@agenteschat/config";

type Hosts = Pick<Config, "DRIVE_PUBLIC_URL" | "PUBLIC_URL" | "EXTRA_TRUSTED_ORIGINS" | "LANDING_URL">;

const appUrls = (config: Hosts) => [config.PUBLIC_URL, ...(config.EXTRA_TRUSTED_ORIGINS ?? [])].map((o) => new URL(o));
/** The name alone: one with dots at its end is the same address. */
const nameOf = (url: URL) => url.hostname.replace(/\.+$/, "");

/** The request's `Host` as an address of `protocol`, or null when it can't be read (no forwarded header is read). */
function askedUrl(req: Request, protocol: string): URL | null {
  const asked = `${protocol}//${req.headers.get("host") || new URL(req.url).host}`;
  return URL.canParse(asked) ? new URL(asked) : null;
}

/**
 * The origin that serves what people and agents made, and nothing else (ADR 0302): `DRIVE_PUBLIC_URL` when it is an
 * address of its own. Null when unset, and when it is one of the app's own addresses: there the app keeps answering.
 */
export function contentOrigin(config: Hosts): string | null {
  const url = config.DRIVE_PUBLIC_URL;
  if (!url) return null;
  const content = new URL(url);
  return appUrls(config).some((own) => nameOf(own) === nameOf(content) && own.port === content.port) ? null : url;
}

/** The app shares the content origin's name, on another port: only there does a request's port decide. */
const sharedName = (config: Hosts, content: URL) => appUrls(config).some((own) => nameOf(own) === nameOf(content));

/**
 * Whether a request came to the content origin, by its `Host` alone. Any spelling of the name counts (capitals, dots
 * at the end, another port), a name under it (`isUnderContentHost`), and a `Host` nobody can read: the app would answer
 * there under that spelling.
 */
export function isContentHost(config: Hosts, req: Request): boolean {
  const origin = contentOrigin(config);
  if (!origin) return false;
  const content = new URL(origin);
  const asked = askedUrl(req, content.protocol);
  if (!asked) return true;
  if (nameOf(asked) !== nameOf(content)) return isUnderContentHost(config, req);
  return asked.port === content.port || !sharedName(config, content);
}

/**
 * Whether a request's `Host` is an address this server was told it is opened at. One that isn't, and is no registered
 * host either, is what a proxy that writes its own `Host` sends: the content origin is then never recognized.
 */
export function isAppHost(config: Hosts, req: Request): boolean {
  const origin = contentOrigin(config);
  const portDecides = origin !== null && sharedName(config, new URL(origin));
  return [...appUrls(config), ...(config.LANDING_URL ? [new URL(config.LANDING_URL)] : [])].some((own) => {
    const asked = askedUrl(req, own.protocol);
    return asked !== null && nameOf(asked) === nameOf(own) && (!portDecides || asked.port === own.port);
  });
}

/**
 * Whether a request came to a name under the content origin's that is none of the app's own: nothing answers there, but
 * for agents' apps (`nameUnderContentHost`).
 * Without this, a wildcard DNS record would open the whole app, sign-in included, beside what people and agents made.
 */
export function isUnderContentHost(config: Hosts, req: Request): boolean {
  const origin = contentOrigin(config);
  if (!origin) return false;
  const content = new URL(origin);
  const asked = askedUrl(req, content.protocol);
  if (!asked || nameOf(asked) === nameOf(content)) return false;
  return isUnderDomain(nameOf(asked), nameOf(content)) && !isAppHost(config, req);
}

/**
 * The part of a request's name before the content origin's (`open`, an app's name), or null when it came to no name
 * under it (`isUnderContentHost`).
 */
export function nameUnderContentHost(config: Hosts, req: Request): string | null {
  const origin = contentOrigin(config);
  if (!origin || !isUnderContentHost(config, req)) return null;
  const content = new URL(origin);
  const asked = askedUrl(req, content.protocol);
  return asked && nameOf(asked).slice(0, -nameOf(content).length - 1);
}

/** The site a name belongs to; a name that is itself on the public suffix list is a site of its own. Null: no public one. */
const siteOf = (host: string) => siteDomain(host) ?? (siteDomain(`x.${host}`) ? host : null);

/**
 * Where the apps agents show answer (ADR 0344): names under the content origin's, on https and on another site than
 * every address the app is opened at (`hosts`: the registered ones too), or else an app could plant cookies where people
 * sign in. `why`: why none can.
 */
export function appsHost(config: Hosts, hosts: readonly string[] = []): { host: string } | { why: string } {
  const origin = contentOrigin(config);
  if (!origin) return { why: "DRIVE_PUBLIC_URL is not set, or is an address of the app" };
  const url = new URL(origin);
  const name = nameOf(url);
  const site = siteOf(name);
  if (url.protocol !== "https:") return { why: "DRIVE_PUBLIC_URL is not https" };
  // Over http a browser doesn't say where a request comes from, which the door has to know.
  if (new URL(config.PUBLIC_URL).protocol !== "https:") return { why: "PUBLIC_URL is not https" };
  if (!site) return { why: "DRIVE_PUBLIC_URL is not a public domain name" };
  const near = [...appUrls(config).map(nameOf), ...hosts].find(
    (own) => siteOf(own) === site || isUnderDomain(own, name) || isUnderDomain(name, own),
  );
  return near ? { why: `DRIVE_PUBLIC_URL is on the same site as ${near}, where people sign in` } : { host: url.host };
}
