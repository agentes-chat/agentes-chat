import type { Config } from "@agenteschat/config";

type Hosts = Pick<Config, "DRIVE_PUBLIC_URL" | "PUBLIC_URL" | "EXTRA_TRUSTED_ORIGINS">;

const appUrls = (config: Hosts) => [config.PUBLIC_URL, ...(config.EXTRA_TRUSTED_ORIGINS ?? [])].map((o) => new URL(o));

/**
 * The origin that serves what people and agents made, and nothing else (ADR 0302): `DRIVE_PUBLIC_URL` when it is an
 * address of its own. Null when unset, and when it is one of the app's own addresses: there the app keeps answering.
 */
export function contentOrigin(config: Hosts): string | null {
  const url = config.DRIVE_PUBLIC_URL;
  if (!url) return null;
  const { host } = new URL(url);
  return appUrls(config).some((own) => own.host === host) ? null : url;
}

/**
 * Whether a request came to the content origin, by its `Host` alone (no forwarded header is read). Any spelling of the
 * name counts (capitals, a last dot, another port), or the app would answer there under that spelling. Only where the
 * app shares the name on another port does the port decide.
 */
export function isContentHost(config: Hosts, req: Request): boolean {
  const origin = contentOrigin(config);
  if (!origin) return false;
  const content = new URL(origin);
  const asked = `${content.protocol}//${req.headers.get("host") ?? new URL(req.url).host}`;
  if (!URL.canParse(asked)) return false;
  const { hostname, port } = new URL(asked);
  if (hostname.replace(/\.$/, "") !== content.hostname) return false;
  return port === content.port || !appUrls(config).some((own) => own.hostname === content.hostname);
}
