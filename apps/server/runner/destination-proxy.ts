import { isEgressTarget } from "@agenteschat/adapters/machine-protocol";
import { parseProxyUrl } from "@agenteschat/adapters/proxy-dial";

/** Runner-local routes. No credentials, patterns, or values supplied by an agent. */
export type DestinationProxies = Record<string, string>;
export function destinationProxies(raw: unknown): DestinationProxies | undefined {
  if (raw === undefined) return;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Expected a destinationProxies map");
  const out: DestinationProxies = {};
  for (const [key, url] of Object.entries(raw)) {
    const [host, p, ...rest] = key.split(":");
    const port = Number(p);
    const proxy = typeof url === "string" && !url.includes("@") ? parseProxyUrl(url) : null;
    if (
      !host ||
      rest.length ||
      !isEgressTarget({ host, port }) ||
      key !== `${host.toLowerCase().replace(/\.$/, "")}:${port}` ||
      !proxy ||
      proxy.port < 1 ||
      typeof url !== "string"
    )
      throw new Error("Invalid destination proxy. Use a lowercase host:port and a proxy URL without credentials.");
    out[key] = url;
  }
  return Object.keys(out).length ? out : undefined;
}
export function proxyForDestination(routes: DestinationProxies | undefined, target: { host: string; port: number }) {
  if (!routes || !isEgressTarget(target)) return null;
  const url = routes[`${target.host.toLowerCase().replace(/\.$/, "")}:${target.port}`];
  if (url === undefined) return null;
  const address = parseProxyUrl(url);
  if (!address) throw new Error("Invalid destination proxy");
  return address;
}
