import {
  type BrowserAction,
  type BrowserCommand,
  type BrowserOffer,
  type BrowserRisk,
  browserCommand,
  browserSite,
  type PairedBrowser,
} from "@agenteschat/adapters/browser-device";

export type Profile = PairedBrowser & { paused: boolean };
export interface Credential {
  server: string;
  token: string;
}
export interface SharedTab {
  tabId: number;
  handle: string;
  agentId: string;
  origin: string;
  title: string;
}

export interface Prompt {
  id: string;
  tabId?: number;
  agentId: string;
  expiresAt: number;
  action: BrowserAction;
  origin: string;
  destination?: string;
  requestHost?: boolean;
  link?: string;
  target?: string;
  value?: string;
  reason: BrowserRisk | "site";
}

export interface Activity {
  action: BrowserAction;
  agentId: string;
  at: number;
  state: "working" | "done" | "denied" | "stopped" | "failed";
}

export interface View {
  profile?: Profile;
  server?: string;
  online: boolean;
  tabs: SharedTab[];
  prompt?: Prompt;
  workingTab?: string;
  recent: Activity[];
  notice?: Issue;
}

export type Issue =
  | "code"
  | "invalid"
  | "access"
  | "offline"
  | "revoked"
  | "tab"
  | "unavailable"
  | "expired"
  | "refused"
  | "capture"
  | "disconnected"
  | "slow";
export class Problem extends Error {
  constructor(readonly issue: Issue) {
    super(issue);
  }
}

export type Message =
  | { type: "view" | "refresh" | "disconnect" }
  | { type: "pair"; pairing: string; name: string }
  | { type: "share"; agentId: string; tabId: number; origin: string }
  | { type: "unshare"; handle: string }
  | { type: "reveal"; id: string }
  | { type: "watch"; handle: string }
  | { type: "decide"; id: string; allow: boolean }
  | { type: "pause"; paused: boolean };

export async function ask(message: Message): Promise<View> {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) throw new Problem(result?.issue ?? "offline");
  return result.value;
}

function pairingParts(input: string) {
  const [server, code, ...extra] = input.trim().split(/\s+/);
  if (!server || !code || extra.length || !/^acbp_[A-Za-z0-9_-]{32}$/.test(code)) return null;
  const url = browserSite(server);
  return url && server.replace(/\/$/, "") === url.origin ? { url, code } : null;
}

export function parsePairing(input: string) {
  const parts = pairingParts(input);
  if (!parts) return null;
  const { url, code } = parts;
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) return null;
  return { server: url.origin, code };
}

/**
 * Why pasted text connects nothing. `https`: the app's own text, of a server at a plain http address. `signIn`: what
 * "Open on another device" copies, a sign-in to the account (`ABCD-EFGH` or its link), which is no browser's code.
 */
export function pairingIssue(input: string): "code" | "https" | "signIn" {
  if (pairingParts(input)) return "https";
  const text = input.trim();
  const link = text.startsWith("agenteschat://connect") || /^https?:\/\/[^/\s]+\/desktop\/handover\b/.test(text);
  return link || /^[A-Za-z0-9]{4}[-\s]?[A-Za-z0-9]{4}$/.test(text) ? "signIn" : "code";
}

/**
 * Where the app opens for this person: a conversation, or their Devices. A code made in the desktop app says so
 * (`desktopApp`): they are signed in there and maybe not in this browser, so the server's own page hands its link to
 * that app. The browser's token is never part of an address.
 */
export function appAddress(
  server: string,
  { orgId, desktopApp }: Pick<Profile, "orgId" | "desktopApp">,
  agent?: string,
) {
  if (!desktopApp) {
    const page = agent ? `dm/agent/${encodeURIComponent(agent)}` : "settings/devices";
    return `${server}/org/${encodeURIComponent(orgId)}/${page}`;
  }
  const query = new URLSearchParams({ server, org: orgId, ...(agent ? { agent } : {}) });
  return `${server}/desktop/back#${encodeURIComponent(`agenteschat://desktop/signed-in?${query}`)}`;
}

/** Only a user invocation on the web app's Devices page can suggest a one-time code.
 * The actual origin is always shown before the person grants access. */
export function pairingPage(value: string | undefined) {
  const url = value && browserSite(value);
  return url && /^\/org\/[^/]+\/settings\/devices\/?$/.test(url.pathname) ? url : null;
}

export function suggestedPairing(pageUrl: string | undefined, text: string) {
  const page = pairingPage(pageUrl);
  const pair = parsePairing(text);
  return page && pair && page.origin === pair.server ? pair : null;
}

/** Chromium site grants cover every port. Our document checks still compare the complete origin. */
export function permissionPattern(url: string) {
  const parsed = browserSite(url);
  if (!parsed) throw new Problem("access");
  return `${parsed.protocol}//${parsed.hostname}/*`;
}

export function allowedSite(value: string | undefined, server: string, domains: readonly string[] | null = null) {
  const url = value && browserSite(value, domains);
  if (
    !url ||
    url.origin === server ||
    ["chromewebstore.google.com", "chrome.google.com", "microsoftedge.microsoft.com"].includes(url.hostname)
  )
    return null;
  return url;
}

/** Treat the endpoint as input too. Never pass unvalidated objects through to a browser API. */
export function validOffer(offer: BrowserOffer, profile: Profile): BrowserCommand | null {
  if (
    profile.paused ||
    typeof offer.id !== "string" ||
    typeof offer.agentName !== "string" ||
    !profile.agents.some((a) => a.id === offer.agentId) ||
    !Number.isSafeInteger(offer.expiresAt) ||
    offer.expiresAt <= Date.now() ||
    (offer.domains !== null && (!Array.isArray(offer.domains) || !offer.domains.every((d) => typeof d === "string")))
  )
    return null;
  return browserCommand(offer.command);
}

/**
 * Whether a site command needs a person (ADR 0304, addendum of 2026-12-14). Within its own tab and origin it never
 * does. Elsewhere the agent decides while the browser lets the extension reach the site. Only a site the person kept
 * from the extension in the browser's own settings takes their gesture (`ask`), which grants that one site.
 */
export function siteAccess(
  command: Extract<BrowserCommand, { url: string }>,
  agentId: string,
  shared: SharedTab[],
  hostPermission: boolean,
) {
  const origin = new URL(command.url).origin;
  const handle = command.action === "navigate" ? command.tab : undefined;
  if (shared.some((tab) => tab.handle === handle && tab.agentId === agentId && tab.origin === origin)) return "tab";
  return hostPermission ? "site" : "ask";
}

/** After the agent's own action on a page, its tab's grant follows the tab to another site for a short while. */
export const FOLLOW_MS = 15_000;
export type Follow = { until: number; domains: readonly string[] | null };

/** The site a granted tab moved to, when the grant may follow it there. The browser's own access is checked apart. */
export function followedSite(url: string | undefined, server: string, follow?: Follow, now = Date.now()) {
  return follow && now <= follow.until ? allowedSite(url, server, follow.domains) : null;
}

/**
 * Why a person decides before this action, if anyone does. A critical consequence the page shows and the agent's own
 * `risk` always ask. Leaving the site asks only where the browser keeps the extension out: a site command it can't
 * reach (`site`), and a link or form its grant can't follow (`externalLink`).
 */
export function reviewReason(
  command: BrowserCommand,
  control?: BrowserRisk,
  access?: ReturnType<typeof siteAccess>,
  externalLink?: string,
): Prompt["reason"] | undefined {
  if (control || command.risk) return control ?? command.risk;
  if (externalLink) return "disclosure";
  if ("url" in command && (!access || access === "ask")) return "site";
}

/** The detached panel is a popup. It must never turn into the person's target window. */
export async function currentTab() {
  const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
  if (win.id === undefined || win.incognito) return undefined;
  const [tab] = await chrome.tabs.query({ windowId: win.id, active: true });
  return tab;
}
